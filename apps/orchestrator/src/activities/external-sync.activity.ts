import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { Integration } from '@prisma/client';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { ExternalPostsRepository } from '@gitroom/nestjs-libraries/database/prisma/external-posts/external-posts.repository';
import {
  ExternalSyncService,
  enabledProviders,
  syncEnabledFor,
  syncIntervalMs,
} from '@gitroom/nestjs-libraries/integrations/external-sync.service';
import {
  ListAuthError,
  RateLimited,
} from '@gitroom/nestjs-libraries/integrations/external-posts';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

// Upper bounds for one pull, so one huge account cannot hold a worker or the platform's quota.
export const MAX_PAGES = 20;
export const MAX_POSTS = 500;
// A check for new posts only reads the newest few pages.
export const MAX_NEW_PAGES = 5;
// New posts are looked for from a day before the newest one seen, so a post the platform listed late is still picked up.
export const OVERLAP_MS = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// How long a failing channel waits before the next try: 1 hour, then 6, then 24.
const BACKOFF = [HOUR, 6 * HOUR, 24 * HOUR];

type Pulled = { saved: number; newest: Date | undefined; capped: boolean };

export type BackfillArgs = {
  organizationId: string;
  integrationId: string;
  days: number;
};
export type BackfillResult = {
  status: 'skipped' | 'already_done' | 'unsupported' | 'ok' | 'failed';
  saved: number;
  note?: string;
};

export type SyncArgs = BackfillArgs;
/** `stop`: the channel cannot be read any more, so its workflow ends (the hourly check restarts it when it can). `ok` and `waiting`: check again after `sleepMs`. */
export type SyncResult = {
  status: 'stop' | 'ok' | 'waiting';
  sleepMs: number;
  saved: number;
  note?: string;
};

@Injectable()
@Activity()
export class ExternalSyncActivity {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _repo: ExternalPostsRepository,
    private _externalSyncService: ExternalSyncService
  ) {}

  /**
   * Pulls the channel's posts from the last `days` days. Safe to run twice. It only reads: a refused call is recorded on the sync row
   * and never touches the channel itself (no disconnect, no reconnect flag), so publishing is not affected.
   */
  @ActivityMethod()
  async backfill({
    organizationId,
    integrationId,
    days,
  }: BackfillArgs): Promise<BackfillResult> {
    const integration = await this._integrationService.getIntegrationById(
      organizationId,
      integrationId
    );
    if (
      !integration ||
      integration.deletedAt ||
      integration.disabled ||
      integration.refreshNeeded ||
      integration.inBetweenSteps
    ) {
      return { status: 'skipped', saved: 0 };
    }

    const sync = await this._repo.getSync(integrationId);
    if (sync?.backfilledAt) return { status: 'already_done', saved: 0 };

    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    if (!provider?.listPosts) {
      await this._repo.saveSync(integrationId, { status: 'unsupported' });
      return { status: 'unsupported', saved: 0 };
    }
    // The sync does not refresh tokens: a failed refresh would flag the channel for reconnect. It records it and waits for the next connect.
    if (
      integration.tokenExpiration &&
      integration.tokenExpiration < new Date()
    ) {
      await this._repo.saveSync(integrationId, { status: 'token_expired' });
      return { status: 'skipped', saved: 0, note: 'token expired' };
    }

    const since = new Date(Date.now() - days * 864e5);
    await this._repo.saveSync(integrationId, {
      status: 'running',
      backfillDays: days,
    });

    let pulled: Pulled;
    try {
      pulled = await this.pull(integration, provider, since, MAX_PAGES);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ListAuthError) {
        await this._repo.saveSync(integrationId, {
          status: 'failed',
          error: message,
          failures: { increment: 1 },
        });
        return { status: 'failed', saved: 0, note: message }; // retrying cannot fix a refused permission
      }
      await this._repo.saveSync(integrationId, {
        status: err instanceof RateLimited ? 'rate_limited' : 'failed',
        error: message,
        failures: { increment: 1 },
      });
      throw err; // the workflow's retry policy backs off and tries again
    }

    await this._repo.saveSync(integrationId, {
      status: 'ok',
      backfilledAt: new Date(),
      lastSuccessAt: new Date(),
      newestSeenAt: pulled.newest ?? null,
      failures: 0,
      error: pulled.capped
        ? `stopped at ${pulled.saved} posts; older posts were not fetched`
        : null,
    });
    return {
      status: 'ok',
      saved: pulled.saved,
      ...(pulled.capped ? { note: 'capped' } : {}),
    };
  }

  /**
   * One check of a channel: the first pull of its older posts if that has not happened, otherwise the posts newer than the last one seen.
   * Failures are recorded and answered with a longer wait (never thrown), so a failing channel does not retry in a tight loop. Like
   * `backfill`, it only reads and never touches the channel itself.
   */
  @ActivityMethod()
  async syncChannel({
    organizationId,
    integrationId,
    days,
  }: SyncArgs): Promise<SyncResult> {
    const integration = await this._integrationService.getIntegrationById(
      organizationId,
      integrationId
    );
    if (
      !integration ||
      integration.deletedAt ||
      integration.disabled ||
      integration.refreshNeeded ||
      integration.inBetweenSteps
    ) {
      return { status: 'stop', sleepMs: 0, saved: 0 };
    }

    // Taking a provider out of EXTERNAL_SYNC_PROVIDERS ends the workflows already running for it at their next check.
    if (!syncEnabledFor(integration.providerIdentifier)) {
      return { status: 'stop', sleepMs: 0, saved: 0 };
    }

    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    if (!provider?.listPosts) {
      await this._repo.saveSync(integrationId, { status: 'unsupported' });
      return { status: 'stop', sleepMs: 0, saved: 0 };
    }

    const interval = syncIntervalMs(provider);
    const sync = await this._repo.getSync(integrationId);
    // An expired token gets a quiet refresh (see refreshQuietly); when that does not work, the sync records it and looks again next time.
    let readable = integration;
    if (
      integration.tokenExpiration &&
      integration.tokenExpiration < new Date()
    ) {
      const token = await this.refreshQuietly(integration, provider);
      if (!token) {
        await this._repo.saveSync(integrationId, { status: 'token_expired' });
        return {
          status: 'waiting',
          sleepMs: interval,
          saved: 0,
          note: 'token expired',
        };
      }
      readable = { ...integration, token };
    }

    const first = !sync?.backfilledAt;
    const from = sync?.newestSeenAt ?? sync?.backfilledAt;
    const since =
      first || !from
        ? new Date(Date.now() - days * 864e5)
        : new Date(from.getTime() - OVERLAP_MS);
    await this._repo.saveSync(integrationId, {
      status: 'running',
      ...(first ? { backfillDays: days } : {}),
    });

    try {
      const pulled = await this.pull(
        readable,
        provider,
        since,
        first ? MAX_PAGES : MAX_NEW_PAGES
      );
      const newest =
        pulled.newest &&
        (!sync?.newestSeenAt || pulled.newest > sync.newestSeenAt)
          ? pulled.newest
          : sync?.newestSeenAt ?? null;
      await this._repo.saveSync(integrationId, {
        status: 'ok',
        ...(first ? { backfilledAt: new Date() } : {}),
        lastSuccessAt: new Date(),
        newestSeenAt: newest,
        failures: 0,
        error:
          first && pulled.capped
            ? `stopped at ${pulled.saved} posts; older posts were not fetched`
            : null,
      });
      return { status: 'ok', sleepMs: interval, saved: pulled.saved };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failures = (sync?.failures ?? 0) + 1;
      await this._repo.saveSync(integrationId, {
        status: err instanceof RateLimited ? 'rate_limited' : 'failed',
        error: message,
        failures: { increment: 1 },
      });
      // A refused permission will not fix itself soon; anything else backs off 1 hour, 6, then 24.
      const wait =
        err instanceof ListAuthError
          ? 6 * HOUR
          : BACKOFF[Math.min(failures - 1, BACKOFF.length - 1)];
      return {
        status: 'waiting',
        sleepMs: Math.max(interval, wait),
        saved: 0,
        note: message,
      };
    }
  }

  /** Makes sure every channel that should be synced has its workflow, spreading the first checks over 5 minutes. Returns how many it ensured. */
  @ActivityMethod()
  async startMissingSyncs(): Promise<number> {
    const providers = enabledProviders().filter(
      (id) => !!this._integrationManager.getSocialIntegration(id)?.listPosts
    );
    if (!providers.length) return 0;

    let ensured = 0;
    for (const channel of await this._repo.listSyncCandidates(providers)) {
      const started = await this._externalSyncService.startSync(
        channel.organizationId,
        channel.id,
        channel.providerIdentifier,
        {
          delayMs: Math.floor(Math.random() * 5 * 60 * 1000),
        }
      );
      if (started) ensured++;
    }
    return ensured;
  }

  /**
   * Some providers' tokens expire within the hour or the month and nothing renews them until someone publishes. This asks the provider
   * for a new one and keeps it, as a normal refresh does, but a failure changes nothing: unlike `RefreshIntegrationService.refresh` it
   * never flags the channel for reconnect or tells the user, because a read must not interrupt publishing.
   *
   * Safe only for providers whose refresh token does not change on use (Google, LinkedIn, Pinterest): a publish refreshing at the same
   * moment saves an equally valid token. Do not switch the sync on for a provider that rotates it without taking a lock shared with
   * publishing. `reConnect` is not called: for these providers it only returns the name and picture, which are kept as they are.
   */
  private async refreshQuietly(
    integration: Integration,
    provider: SocialProvider
  ): Promise<string | undefined> {
    if (!integration.refreshToken) return undefined;
    try {
      const refreshed = await provider.refreshToken(integration.refreshToken);
      if (!refreshed?.accessToken) return undefined;
      await this._integrationService.createOrUpdateIntegration(
        undefined,
        !!provider.oneTimeToken,
        integration.organizationId,
        integration.name,
        integration.picture!,
        'social',
        integration.internalId,
        integration.providerIdentifier,
        refreshed.accessToken,
        refreshed.refreshToken || integration.refreshToken, // never replace the stored one with nothing
        refreshed.expiresIn
      );
      return refreshed.accessToken;
    } catch {
      return undefined;
    }
  }

  // Lists the channel's posts newest first until they are older than `since`, there are no more pages, or a limit is reached.
  private async pull(
    integration: Integration,
    provider: SocialProvider,
    since: Date,
    maxPages: number
  ): Promise<Pulled> {
    let saved = 0;
    let pages = 0;
    let cursor: string | undefined;
    let newest: Date | undefined;
    do {
      const page = await provider.listPosts!(
        integration.internalId,
        integration.token,
        since,
        cursor
      );
      saved += await this._repo.upsertPosts(
        integration.organizationId,
        integration.id,
        page.posts
      );
      for (const post of page.posts)
        if (!newest || post.publishedAt > newest) newest = post.publishedAt;
      cursor = page.next;
      pages++;
    } while (cursor && pages < maxPages && saved < MAX_POSTS);
    return { saved, newest, capped: !!cursor };
  }
}
