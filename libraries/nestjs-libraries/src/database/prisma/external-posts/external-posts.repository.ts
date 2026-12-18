import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { ExternalPostItem } from '@gitroom/nestjs-libraries/integrations/external-posts';

export type SyncState = {
  status?: string;
  backfillDays?: number;
  backfilledAt?: Date | null;
  newestSeenAt?: Date | null;
  lastSuccessAt?: Date | null;
  failures?: number | { increment: number };
  error?: string | null;
};

@Injectable()
export class ExternalPostsRepository {
  constructor(
    private _posts: PrismaRepository<'externalPost'>,
    private _sync: PrismaRepository<'externalPostSync'>,
    private _integration: PrismaRepository<'integration'>,
    private _postizPosts: PrismaRepository<'post'>
  ) {}

  getSync(integrationId: string) {
    return this._sync.model.externalPostSync.findUnique({
      where: { integrationId },
    });
  }

  saveSync(integrationId: string, data: SyncState) {
    const { failures, ...rest } = data;
    return this._sync.model.externalPostSync.upsert({
      where: { integrationId },
      create: {
        integrationId,
        ...rest,
        failures: typeof failures === 'number' ? failures : 0,
      },
      update: { ...rest, ...(failures !== undefined ? { failures } : {}) },
    });
  }

  // Safe to repeat: a retried or overlapping run just rewrites the same rows.
  async upsertPosts(
    organizationId: string,
    integrationId: string,
    posts: ExternalPostItem[]
  ) {
    const now = new Date();
    for (const p of posts) {
      const fields = {
        altIds: p.altIds?.length ? JSON.stringify(p.altIds) : null,
        url: p.url ?? null,
        content: p.content,
        mediaType: p.mediaType ?? null,
        thumbnail: p.thumbnail ?? null,
        publishedAt: p.publishedAt,
        removedAt: null as Date | null,
        ...(p.metrics?.length
          ? { metrics: JSON.stringify(p.metrics), metricsAt: now }
          : {}),
      };
      await this._posts.model.externalPost.upsert({
        where: {
          integrationId_platformPostId: {
            integrationId,
            platformPostId: p.platformPostId,
          },
        },
        create: {
          organizationId,
          integrationId,
          platformPostId: p.platformPostId,
          ...fields,
        },
        update: fields,
      });
    }
    return posts.length;
  }

  // Channels that can have posts listed: not deleted. Their sync state comes with them.
  getChannels(organizationId: string, integrationId?: string) {
    return this._integration.model.integration.findMany({
      where: {
        organizationId,
        deletedAt: null,
        ...(integrationId ? { id: integrationId } : {}),
      },
      select: { id: true, name: true, picture: true, providerIdentifier: true },
    });
  }

  // Channels whose posts should be synced: on a provider the sync is switched on for, and in a state where reading is allowed.
  listSyncCandidates(providerIdentifiers: string[]) {
    return this._integration.model.integration.findMany({
      where: {
        providerIdentifier: { in: providerIdentifiers },
        deletedAt: null,
        disabled: false,
        refreshNeeded: false,
        inBetweenSteps: false,
      },
      select: { id: true, organizationId: true, providerIdentifier: true },
    });
  }

  getSyncStates(integrationIds: string[]) {
    return this._sync.model.externalPostSync.findMany({
      where: { integrationId: { in: integrationIds } },
    });
  }

  listInRange(
    organizationId: string,
    integrationIds: string[],
    startDate: Date,
    endDate: Date,
    take: number
  ) {
    return this._posts.model.externalPost.findMany({
      where: {
        organizationId,
        integrationId: { in: integrationIds },
        removedAt: null,
        publishedAt: { gte: startDate, lte: endDate },
      },
      orderBy: { publishedAt: 'desc' },
      take,
    });
  }

  // The platform ids and links of the posts Postiz published itself (deleted ones count too: it still published them).
  async findPublishedByPostiz(
    organizationId: string,
    ids: string[],
    urls: string[]
  ) {
    const knownIds = new Set<string>();
    const knownUrls = new Set<string>();
    for (let i = 0; i < Math.max(ids.length, urls.length); i += 500) {
      const found = await this._postizPosts.model.post.findMany({
        where: {
          organizationId,
          // Posts of a deleted channel no longer show in Postiz, so they do not count as published through it.
          integration: { deletedAt: null },
          OR: [
            { releaseId: { in: ids.slice(i, i + 500) } },
            { releaseURL: { in: urls.slice(i, i + 500) } },
          ],
        },
        select: { releaseId: true, releaseURL: true },
      });
      found.forEach((post) => {
        if (post.releaseId) knownIds.add(post.releaseId);
        if (post.releaseURL) knownUrls.add(post.releaseURL);
      });
    }
    return { knownIds, knownUrls };
  }
}
