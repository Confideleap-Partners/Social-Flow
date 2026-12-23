import { createHmac, timingSafeEqual } from 'crypto';

export interface InstagramCommentEvent {
  accountId: string;
  commentId: string;
  mediaId: string;
  commenterId: string;
  username?: string;
  text: string;
  timestamp: number;
}

export function verifyMetaSignature(
  rawBody: Buffer,
  header: string | undefined,
  appSecret: string
): boolean {
  const expected = Buffer.from(
    `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`
  );
  const supplied = Buffer.from(header || '');
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

// New comments by other people; anything else in the delivery is ignored.
export function parseCommentEvents(payload: any): InstagramCommentEvent[] {
  return (payload?.entry || []).flatMap((entry: any) =>
    (entry?.changes || [])
      .filter((change: any) => change?.field === 'comments')
      .map((change: any) => ({
        accountId: String(entry.id),
        commentId: String(change.value?.id || change.value?.comment_id || ''),
        mediaId: String(change.value?.media?.id || ''),
        commenterId: String(change.value?.from?.id || ''),
        username: change.value?.from?.username,
        text: String(change.value?.text || ''),
        timestamp: Number(entry.time) || Math.floor(Date.now() / 1000),
      }))
      .filter(
        (event: InstagramCommentEvent) =>
          event.commentId &&
          event.mediaId &&
          event.commenterId &&
          event.commenterId !== event.accountId
      )
  );
}
