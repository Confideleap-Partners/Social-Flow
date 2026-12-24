import { createHmac } from 'crypto';
import { parseCommentEvents, verifyMetaSignature } from './instagram.webhook';

describe('instagram webhook', () => {
  it('verifies the signature over the raw bytes', () => {
    const raw = Buffer.from('{"a":1}');
    const good = `sha256=${createHmac('sha256', 's')
      .update(raw)
      .digest('hex')}`;
    expect(verifyMetaSignature(raw, good, 's')).toBe(true);
    expect(verifyMetaSignature(Buffer.from('{}'), good, 's')).toBe(false);
    expect(verifyMetaSignature(raw, undefined, 's')).toBe(false);
  });

  it("keeps other people's comments only", () => {
    const value = (from: string) => ({
      id: 'c1',
      text: 'link',
      from: { id: from },
      media: { id: 'm1' },
    });
    const events = parseCommentEvents({
      entry: [
        {
          id: '10',
          time: 1,
          changes: [
            { field: 'comments', value: value('20') },
            { field: 'comments', value: value('10') },
            { field: 'mentions', value: value('20') },
          ],
        },
      ],
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ accountId: '10', commenterId: '20' });
  });

  it('reads new Facebook Page comments and ignores other feed activity', () => {
    const value = (item: string, verb: string) => ({
      item,
      verb,
      comment_id: 'p_c',
      post_id: '10_99',
      from: { id: '20', name: 'Asha' },
      message: 'link',
    });
    const events = parseCommentEvents({
      object: 'page',
      entry: [
        {
          id: '10',
          time: 1,
          changes: [
            { field: 'feed', value: value('comment', 'add') },
            { field: 'feed', value: value('comment', 'edited') },
            { field: 'feed', value: value('reaction', 'add') },
          ],
        },
      ],
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      providers: ['facebook'],
      mediaId: '10_99',
      username: 'Asha',
    });
  });
});
