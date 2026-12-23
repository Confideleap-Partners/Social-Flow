import { createHmac } from 'crypto';
import { parseCommentEvents, verifyMetaSignature } from './instagram.webhook';

describe('instagram webhook', () => {
  it('verifies the signature over the raw bytes', () => {
    const raw = Buffer.from('{"a":1}');
    const good = `sha256=${createHmac('sha256', 's').update(raw).digest('hex')}`;
    expect(verifyMetaSignature(raw, good, 's')).toBe(true);
    expect(verifyMetaSignature(Buffer.from('{}'), good, 's')).toBe(false);
    expect(verifyMetaSignature(raw, undefined, 's')).toBe(false);
  });

  it('keeps other people\'s comments only', () => {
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
});
