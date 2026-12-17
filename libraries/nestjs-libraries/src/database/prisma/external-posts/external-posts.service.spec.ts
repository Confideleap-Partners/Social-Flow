import { ExternalPostsService, SCAN_LIMIT } from './external-posts.service';

const day = (d: number) => new Date(Date.UTC(2026, 11, d));
const row = (id: string, d: number, over: Record<string, unknown> = {}) => ({
  id: `row-${id}`,
  organizationId: 'org',
  integrationId: 'ch1',
  platformPostId: id,
  altIds: null,
  url: `https://x/p/${id}`,
  content: id,
  mediaType: 'image',
  thumbnail: null,
  publishedAt: day(d),
  metrics: null,
  metricsAt: null,
  removedAt: null,
  ...over,
});
const channel = {
  id: 'ch1',
  name: 'Brand',
  picture: null,
  providerIdentifier: 'instagram',
};

function setup(
  rows: any[],
  postiz: { releaseId?: string; releaseURL?: string }[] = [],
  channels = [channel]
) {
  const repo = {
    getChannels: jest.fn().mockResolvedValue(channels),
    getSyncStates: jest
      .fn()
      .mockResolvedValue([
        {
          integrationId: 'ch1',
          status: 'ok',
          backfilledAt: day(1),
          lastSuccessAt: day(1),
          error: null,
        },
      ]),
    listInRange: jest.fn().mockResolvedValue(rows),
    findPublishedByPostiz: jest.fn().mockResolvedValue({
      knownIds: new Set(postiz.map((p) => p.releaseId).filter(Boolean)),
      knownUrls: new Set(postiz.map((p) => p.releaseURL).filter(Boolean)),
    }),
  };
  return {
    repo,
    run: (q: Record<string, unknown> = {}) =>
      new ExternalPostsService(repo as any).getExternalPosts('org', {
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        ...q,
      } as any),
  };
}

describe('getExternalPosts', () => {
  const rows = [row('a', 14), row('b', 12), row('c', 10)];

  it('marks posts Postiz published (by id or link) as socialflow, the rest as external', async () => {
    const { run } = setup(rows, [
      { releaseId: 'a' },
      { releaseURL: 'https://x/p/b' },
    ]);
    const r = await run();
    expect(r.posts.map((p) => [p.platformPostId, p.source])).toEqual([
      ['a', 'socialflow'],
      ['b', 'socialflow'],
      ['c', 'external'],
    ]);
  });

  it('also matches an alternative id (a post can be saved under a different id than the one the platform lists)', async () => {
    const { run } = setup(
      [row('99_5', 14, { altIds: JSON.stringify(['777']) })],
      [{ releaseId: '777' }]
    );
    expect((await run()).posts[0].source).toBe('socialflow');
  });

  it('source=external returns only what Postiz did not publish; source=socialflow the opposite', async () => {
    const { run } = setup(rows, [{ releaseId: 'a' }]);
    expect(
      (await run({ source: 'external' })).posts.map((p) => p.platformPostId)
    ).toEqual(['b', 'c']);
    expect(
      (await run({ source: 'socialflow' })).posts.map((p) => p.platformPostId)
    ).toEqual(['a']);
  });

  it('pages after marking, and reports the total', async () => {
    const { run } = setup(rows, [{ releaseId: 'a' }]);
    const r = await run({ source: 'external', limit: 1, page: 2 });
    expect(r.posts.map((p) => p.platformPostId)).toEqual(['c']);
    expect(r.total).toBe(2);
  });

  it('asks only for the organization, its live channels and the range', async () => {
    const { repo, run } = setup(rows);
    await run({ integrationId: 'ch1' });
    expect(repo.getChannels).toHaveBeenCalledWith('org', 'ch1');
    expect(repo.listInRange).toHaveBeenCalledWith(
      'org',
      ['ch1'],
      new Date('2026-12-01'),
      new Date('2026-12-31'),
      SCAN_LIMIT
    );
  });

  it('returns nothing, and does not look further, when the organization has no live channel', async () => {
    const { repo, run } = setup(rows, [], []);
    expect(await run()).toEqual({
      posts: [],
      total: 0,
      channels: [],
      truncated: false,
    });
    expect(repo.listInRange).not.toHaveBeenCalled();
  });

  it('shows each channel\'s sync state, with "pending" for one never synced', async () => {
    const { run } = setup(rows, [], [channel, { ...channel, id: 'ch2' }]);
    expect(
      (await run()).channels.map((c) => [c.integrationId, c.status])
    ).toEqual([
      ['ch1', 'ok'],
      ['ch2', 'pending'],
    ]);
  });

  it('parses stored metrics and ignores broken JSON', async () => {
    const m = [{ label: 'Likes', data: [], percentageChange: 0 }];
    const { run } = setup([
      row('a', 14, { metrics: JSON.stringify(m) }),
      row('b', 12, { metrics: '{oops', altIds: 'not json' }),
    ]);
    const r = await run();
    expect(r.posts[0].metrics).toEqual(m);
    expect(r.posts[1].metrics).toEqual([]);
  });

  it('says so when the range holds more posts than it can mark', async () => {
    const { run } = setup(
      Array.from({ length: SCAN_LIMIT }, (_, i) => row(String(i), 1))
    );
    expect((await run()).truncated).toBe(true);
  });
});
