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

  it('lists conversations oldest message first, telling our messages from theirs', async () => {
    const them = { id: 'u1', username: 'ann' };
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          {
            id: 't1',
            updated_time: 'now',
            participants: {
              data: [{ id: 'other-id', username: 'acme' }, them],
            },
            messages: {
              data: [
                {
                  id: 'm2',
                  message: 'hello',
                  from: { username: 'acme' },
                  created_time: '2',
                },
                { id: 'm1', message: 'hi', from: them, created_time: '1' },
              ],
            },
          },
        ],
      }),
    });
    const dm = metaDm({
      providerIdentifier: 'instagram-standalone',
      internalId: '42',
      token: 'tok',
      profile: 'acme',
    });

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ profile_pic: 'https://cdn/ann.jpg' }) });

    const [thread] = await dm.conversations();

    expect(fetchMock.mock.calls[0][0]).toContain(
      '/me/conversations?platform=instagram'
    );
    expect(fetchMock.mock.calls[0][1].method).toBe('GET');
    expect(thread.participant).toEqual({ id: 'u1', name: 'ann', picture: 'https://cdn/ann.jpg' });
    expect(thread.messages.map((m) => [m.id, m.fromMe])).toEqual([
      ['m1', false],
      ['m2', true],
    ]);
  });

  it('sends a message to the person', async () => {
    await metaDm({
      providerIdentifier: 'facebook',
      internalId: '42',
      token: 'tok',
    }).send('u1', 'yo');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://graph.facebook.com/v20.0/42/messages'
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      recipient: { id: 'u1' },
      message: { text: 'yo' },
    });
  });
});
