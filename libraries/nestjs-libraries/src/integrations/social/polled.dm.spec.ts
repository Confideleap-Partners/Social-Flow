import { isPolledProvider, polledDm } from './polled.dm';

describe('polledDm', () => {
  const reply = (body: unknown) => ({ ok: true, json: async () => body });

  it('keeps X off until it is switched on', () => {
    delete process.env.X_DM_AUTOMATION;
    expect(isPolledProvider('x')).toBe(false);
    expect(isPolledProvider('threads')).toBe(true);
    expect(isPolledProvider('linkedin')).toBe(false);
  });

  it('skips our own Threads replies', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      reply({
        data: [
          { id: '1', username: 'me', text: 'x' },
          { id: '2', username: 'asha', text: 'link' },
        ],
      })
    ) as any;
    const comments = await polledDm({
      providerIdentifier: 'threads',
      internalId: '7',
      token: 't',
      profile: 'me',
    }).comments('m');
    expect(comments).toEqual([
      expect.objectContaining({
        commentId: '2',
        commenterId: 'asha',
        mediaId: 'm',
      }),
    ]);
  });

  it('nests a LinkedIn Page reply under the comment, on its post', async () => {
    const fetchMock = jest.fn().mockResolvedValue(reply({}));
    global.fetch = fetchMock as any;
    await polledDm({
      providerIdentifier: 'linkedin-page',
      internalId: '9',
      token: 't',
    }).privateReply('urn:li:comment:(urn:li:share:5,6)', 'hi');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      actor: 'urn:li:organization:9',
      object: 'urn:li:share:5',
      parentComment: 'urn:li:comment:(urn:li:share:5,6)',
    });
  });
});
