import { createHmac, timingSafeEqual } from 'crypto';
import type { DmProvider } from '@gitroom/nestjs-libraries/integrations/social/meta.dm';

export interface InstagramCommentEvent {
  // Channel types that can own the account or Page this comment is on.
  providers: DmProvider[];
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

// New comments by other people, from Instagram or a Facebook Page; anything else is ignored.
export function parseCommentEvents(payload: any): InstagramCommentEvent[] {
  const page = payload?.object === 'page';
  return (payload?.entry || []).flatMap((entry: any) =>
    (entry?.changes || [])
      .filter((change: any) =>
        page
          ? change?.field === 'feed' &&
            change.value?.item === 'comment' &&
            change.value?.verb === 'add'
          : change?.field === 'comments'
      )
      .map(({ value }: any) => ({
        providers: page ? ['facebook'] : ['instagram-standalone', 'instagram'],
        accountId: String(entry.id),
        commentId: String(value?.id || value?.comment_id || ''),
        mediaId: String((page ? value?.post_id : value?.media?.id) || ''),
        commenterId: String(value?.from?.id || ''),
        username: (page ? value?.from?.name : value?.from?.username)?.slice(
          0,
          100
        ),
        // SocialFlow caps the text it stores; Facebook comments can be longer.
        text: String((page ? value?.message : value?.text) || '').slice(
          0,
          5000
        ),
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
