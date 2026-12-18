import { ExternalPostsRepository } from './external-posts.repository';

function setup() {
  const findPostiz = jest.fn().mockResolvedValue([
    { releaseId: 'a', releaseURL: null },
    { releaseId: null, releaseURL: 'https://x/p/b' },
  ]);
  const findChannels = jest.fn().mockResolvedValue([]);
  const repo = new ExternalPostsRepository(
    { model: {} } as any,
    { model: {} } as any,
    { model: { integration: { findMany: findChannels } } } as any,
    { model: { post: { findMany: findPostiz } } } as any
  );
  return { repo, findPostiz, findChannels };
}

describe('ExternalPostsRepository', () => {
  it('counts only posts of channels that are not deleted as published through Postiz', async () => {
    const { repo, findPostiz } = setup();
    const known = await repo.findPublishedByPostiz(
      'org',
      ['a', 'b'],
      ['https://x/p/b']
    );
    expect(known).toEqual({
      knownIds: new Set(['a']),
      knownUrls: new Set(['https://x/p/b']),
    });
    expect(findPostiz.mock.calls[0][0].where).toMatchObject({
      organizationId: 'org',
      integration: { deletedAt: null },
    });
  });

  it('looks up in chunks of 500', async () => {
    const { repo, findPostiz } = setup();
    await repo.findPublishedByPostiz(
      'org',
      Array.from({ length: 1200 }, (_, i) => String(i)),
      []
    );
    expect(findPostiz).toHaveBeenCalledTimes(3);
  });

  it('lists the channels to sync: on the given providers, live, enabled, not waiting for a reconnect or a page choice', async () => {
    const { repo, findChannels } = setup();
    await repo.listSyncCandidates(['instagram']);
    expect(findChannels.mock.calls[0][0].where).toEqual({
      providerIdentifier: { in: ['instagram'] },
      deletedAt: null,
      disabled: false,
      refreshNeeded: false,
      inBetweenSteps: false,
    });
  });
});
