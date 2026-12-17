import { Injectable } from '@nestjs/common';
import { ExternalPostsRepository } from '@gitroom/nestjs-libraries/database/prisma/external-posts/external-posts.repository';
import { GetExternalPostsDto } from '@gitroom/nestjs-libraries/dtos/external-posts/get.external.posts.dto';

// Most rows one request looks at. Marking the source needs the whole range, so a range with more posts than this is cut and says so.
export const SCAN_LIMIT = 2000;
const CHUNK = 500;

const parse = (value: string | null | undefined): unknown[] => {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

@Injectable()
export class ExternalPostsService {
  constructor(private _repository: ExternalPostsRepository) {}

  async getExternalPosts(organizationId: string, query: GetExternalPostsDto) {
    const channels = await this._repository.getChannels(organizationId, query.integrationId);
    if (!channels.length) return { posts: [], channels: [], truncated: false };

    const byId = new Map(channels.map((c) => [c.id, c]));
    const [rows, states] = await Promise.all([
      this._repository.listInRange(organizationId, [...byId.keys()], new Date(query.startDate), new Date(query.endDate), SCAN_LIMIT),
      this._repository.getSyncStates([...byId.keys()]),
    ]);

    // Postiz is the source when it holds a post with the same platform id (or a known alternative id) or the same link.
    const ids = new Set<string>(), urls = new Set<string>();
    for (const r of rows) {
      ids.add(r.platformPostId);
      parse(r.altIds).forEach((a) => ids.add(String(a)));
      if (r.url) urls.add(r.url);
    }
    const knownIds = new Set<string>(), knownUrls = new Set<string>();
    const idList = [...ids], urlList = [...urls];
    for (let i = 0; i < Math.max(idList.length, urlList.length); i += CHUNK) {
      const found = await this._repository.findPublishedByPostiz(organizationId, idList.slice(i, i + CHUNK), urlList.slice(i, i + CHUNK));
      found.forEach((f) => {
        if (f.releaseId) knownIds.add(f.releaseId);
        if (f.releaseURL) knownUrls.add(f.releaseURL);
      });
    }

    const want = query.source ?? 'all';
    const marked = rows
      .map((r) => {
        const viaPostiz = knownIds.has(r.platformPostId) || parse(r.altIds).some((a) => knownIds.has(String(a))) || (!!r.url && knownUrls.has(r.url));
        return {
          id: r.id,
          integration: byId.get(r.integrationId)!,
          source: viaPostiz ? ('socialflow' as const) : ('external' as const),
          platformPostId: r.platformPostId,
          url: r.url,
          content: r.content,
          mediaType: r.mediaType,
          thumbnail: r.thumbnail,
          publishedAt: r.publishedAt,
          metrics: parse(r.metrics),
          metricsAt: r.metricsAt,
        };
      })
      .filter((p) => want === 'all' || p.source === want);

    const limit = query.limit ?? 100, page = query.page ?? 0;
    return {
      posts: marked.slice(page * limit, (page + 1) * limit),
      total: marked.length,
      channels: channels.map((c) => {
        const s = states.find((x) => x.integrationId === c.id);
        return { integrationId: c.id, status: s?.status ?? 'pending', backfilledAt: s?.backfilledAt ?? null, lastSuccessAt: s?.lastSuccessAt ?? null, error: s?.error ?? null };
      }),
      truncated: rows.length >= SCAN_LIMIT,
    };
  }
}
