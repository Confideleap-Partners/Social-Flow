import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { ExternalPostsRepository } from '@gitroom/nestjs-libraries/database/prisma/external-posts/external-posts.repository';
import { ListAuthError, RateLimited } from '@gitroom/nestjs-libraries/integrations/external-posts';

// Upper bounds for one backfill, so one huge account cannot hold a worker or the platform's quota.
export const MAX_PAGES = 20;
export const MAX_POSTS = 500;

export type BackfillArgs = { organizationId: string; integrationId: string; days: number };
export type BackfillResult = { status: 'skipped' | 'already_done' | 'unsupported' | 'ok' | 'failed'; saved: number; note?: string };

@Injectable()
@Activity()
export class ExternalSyncActivity {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _repo: ExternalPostsRepository
  ) {}

  /**
   * Pulls the channel's posts from the last `days` days. Safe to run twice. It only reads: a refused call is recorded on the sync row
   * and never touches the channel itself (no disconnect, no reconnect flag), so publishing is not affected.
   */
  @ActivityMethod()
  async backfill({ organizationId, integrationId, days }: BackfillArgs): Promise<BackfillResult> {
    const integration = await this._integrationService.getIntegrationById(organizationId, integrationId);
    if (!integration || integration.deletedAt || integration.disabled || integration.refreshNeeded || integration.inBetweenSteps) {
      return { status: 'skipped', saved: 0 };
    }

    const sync = await this._repo.getSync(integrationId);
    if (sync?.backfilledAt) return { status: 'already_done', saved: 0 };

    const provider = this._integrationManager.getSocialIntegration(integration.providerIdentifier);
    if (!provider?.listPosts) {
      await this._repo.saveSync(integrationId, { status: 'unsupported' });
      return { status: 'unsupported', saved: 0 };
    }
    // The sync does not refresh tokens: a failed refresh would flag the channel for reconnect. It records it and waits for the next connect.
    if (integration.tokenExpiration && integration.tokenExpiration < new Date()) {
      await this._repo.saveSync(integrationId, { status: 'token_expired' });
      return { status: 'skipped', saved: 0, note: 'token expired' };
    }

    const since = new Date(Date.now() - days * 864e5);
    await this._repo.saveSync(integrationId, { status: 'running', backfillDays: days });

    let saved = 0, pages = 0, cursor: string | undefined, newest: Date | undefined;
    try {
      do {
        const page = await provider.listPosts(integration.internalId, integration.token, since, cursor);
        saved += await this._repo.upsertPosts(organizationId, integrationId, page.posts);
        for (const p of page.posts) if (!newest || p.publishedAt > newest) newest = p.publishedAt;
        cursor = page.next;
        pages++;
      } while (cursor && pages < MAX_PAGES && saved < MAX_POSTS);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ListAuthError) {
        await this._repo.saveSync(integrationId, { status: 'failed', error: message, failures: { increment: 1 } });
        return { status: 'failed', saved, note: message }; // retrying cannot fix a refused permission
      }
      await this._repo.saveSync(integrationId, { status: err instanceof RateLimited ? 'rate_limited' : 'failed', error: message, failures: { increment: 1 } });
      throw err; // the workflow's retry policy backs off and tries again
    }

    await this._repo.saveSync(integrationId, {
      status: 'ok',
      backfilledAt: new Date(),
      lastSuccessAt: new Date(),
      newestSeenAt: newest ?? null,
      failures: 0,
      error: cursor ? `stopped at ${saved} posts; older posts were not fetched` : null,
    });
    return { status: 'ok', saved, ...(cursor ? { note: 'capped' } : {}) };
  }
}
