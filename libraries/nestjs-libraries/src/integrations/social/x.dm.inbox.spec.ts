const get = jest.fn();
const sendDmToParticipant = jest.fn().mockResolvedValue({});
jest.mock('twitter-api-v2', () => ({
  TwitterApi: jest.fn(() => ({ v2: { get, sendDmToParticipant } })),
}));
import { isXDmInbox, xDmInbox } from './x.dm.inbox';

describe('X DM inbox', () => {
  const channel = { internalId: '1', token: 'a:b' };

  it('is on only for X, and only with the switch', () => {
    delete process.env.X_DM_INBOX;
    expect(isXDmInbox('x')).toBe(false);
    process.env.X_DM_INBOX = 'true';
    expect(isXDmInbox('x')).toBe(true);
    expect(isXDmInbox('threads')).toBe(false);
  });

  it('groups messages by person, oldest first, and looks up people who never wrote', async () => {
    const event = (id: string, conversation: string, sender: string) => ({
      id,
      dm_conversation_id: conversation,
      sender_id: sender,
      text: id,
      created_at: id,
    });
    get.mockResolvedValueOnce({
      data: [event('3', '1-2', '1'), event('2', '1-2', '2'), event('1', '1-9', '1'), event('0', 'group', '2')],
      includes: { users: [{ id: '2', name: 'Ann', profile_image_url: 'pic' }] },
    });
    get.mockResolvedValueOnce({ data: [{ id: '9', username: 'bob' }] });

    const threads = await xDmInbox(channel).conversations();

    expect(get.mock.calls[1][1].ids).toBe('9');
    expect(threads.map((t) => [t.participant.name, t.participant.picture])).toEqual([['Ann', 'pic'], ['bob', undefined]]);
    expect(threads[0].messages.map((m) => [m.id, m.fromMe])).toEqual([['2', false], ['3', true]]);
  });

  it('sends to the person', async () => {
    await xDmInbox(channel).send('2', 'yo');
    expect(sendDmToParticipant).toHaveBeenCalledWith('2', { text: 'yo' });
  });
});
