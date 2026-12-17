import { Injectable } from '@nestjs/common';
import { ExternalPostsRepository } from '@gitroom/nestjs-libraries/database/prisma/external-posts/external-posts.repository';
import { GetExternalPostsDto } from '@gitroom/nestjs-libraries/dtos/external-posts/get.external.posts.dto';

// Most rows one request looks at. Marking the source needs the whole range, so a range with more posts than this is cut and says so.
export const SCAN_LIMIT = 2000;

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
    const channels = await this._repository.getChannels(
      organizationId,
      query.integrationId
    );
    if (!channels.length)
      return { posts: [], total: 0, channels: [], truncated: false };

    const byId = new Map(channels.map((c) => [c.id, c]));
    const [rows, states] = await Promise.all([
      this._repository.listInRange(
        organizationId,
        [...byId.keys()],
        new Date(query.startDate),
        new Date(query.endDate),
        SCAN_LIMIT
      ),
      this._repository.getSyncStates([...byId.keys()]),
    ]);

    // Postiz is the source when it holds a post with the same platform id (or a known alternative id) or the same link.
    const ids = new Set<string>();
    const urls = new Set<string>();
    for (const row of rows) {
      ids.add(row.platformPostId);
      parse(row.altIds).forEach((alt) => ids.add(String(alt)));
      if (row.url) urls.add(row.url);
    }
    const { knownIds, knownUrls } =
      await this._repository.findPublishedByPostiz(
        organizationId,
        [...ids],
        [...urls]
      );

    const want = query.source ?? 'all';
    const marked = rows
      .map((r) => {
        const viaPostiz =
          knownIds.has(r.platformPostId) ||
          parse(r.altIds).some((a) => knownIds.has(String(a))) ||
          (!!r.url && knownUrls.has(r.url));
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

    const limit = query.limit ?? 100;
    const page = query.page ?? 1;
    return {
      posts: marked.slice((page - 1) * limit, page * limit),
      total: marked.length,
      channels: channels.map((c) => {
        const s = states.find((x) => x.integrationId === c.id);
        return {
          integrationId: c.id,
          status: s?.status ?? 'pending',
          backfilledAt: s?.backfilledAt ?? null,
          lastSuccessAt: s?.lastSuccessAt ?? null,
          error: s?.error ?? null,
        };
      }),
      truncated: rows.length >= SCAN_LIMIT,
    };
  }
}
