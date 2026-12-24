import { metaDm } from './meta.dm';

describe('metaDm', () => {
  const fetchMock = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({}) });
  beforeEach(() => {
    fetchMock.mockClear();
    global.fetch = fetchMock as any;
  });

  it.each([
    [
      'instagram-standalone',
      'tok',
      'https://graph.instagram.com/v21.0',
      'replies',
    ],
    ['instagram', 'tok___user', 'https://graph.facebook.com/v20.0', 'replies'],
    ['facebook', 'tok', 'https://graph.facebook.com/v20.0', 'comments'],
  ] as const)(
    'calls the right host and paths for %s',
    async (providerIdentifier, token, host, reply) => {
      const dm = metaDm({ providerIdentifier, internalId: '42', token });
      await dm.privateReply('c1', 'hi');
      await dm.publicReply('c1', 'sent');
      expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
        `${host}/42/messages`,
        `${host}/c1/${reply}`,
      ]);
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
        'Bearer tok'
      );
    }
  );
});
