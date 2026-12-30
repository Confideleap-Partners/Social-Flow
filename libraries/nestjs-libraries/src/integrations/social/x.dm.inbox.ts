import { TwitterApi } from 'twitter-api-v2';
import type { DmConversation } from '@gitroom/nestjs-libraries/integrations/social/meta.dm';

// X bills every DM and user read to the app, so the inbox has its own switch.
export const isXDmInbox = (providerIdentifier?: string) =>
  providerIdentifier === 'x' && process.env.X_DM_INBOX === 'true';

const userFields = 'name,username,profile_image_url';

// twitter-api-v2 reports the HTTP status as `code`.
const guard = <T>(promise: Promise<T>) =>
  promise.catch((error: any) => {
    throw Object.assign(new Error(error?.data?.detail || error?.message), {
      status: error?.code,
    });
  });

export function xDmInbox(channel: { internalId: string; token: string }) {
  const [accessToken, accessSecret] = channel.token.split(':');
  const client = new TwitterApi({
    appKey: process.env.X_API_KEY!,
    appSecret: process.env.X_API_SECRET!,
    accessToken,
    accessSecret,
  });

  return {
    // One page of the latest 100 messages; X only returns the last 30 days.
    conversations: async (): Promise<DmConversation[]> => {
      const response: any = await guard(
        client.v2.get('dm_events', {
          event_types: 'MessageCreate',
          max_results: 100,
          'dm_event.fields': 'created_at,sender_id,dm_conversation_id,text',
          expansions: 'sender_id',
          'user.fields': userFields,
        })
      );
      // Newest first. A one-to-one conversation is named "<id>-<id>"; groups are skipped.
      const threads = new Map<string, { other: string; events: any[] }>();
      for (const event of response.data || []) {
        const ids = String(event.dm_conversation_id).split('-');
        const other = ids.find((id) => id !== channel.internalId);
        if (ids.length !== 2 || !other) continue;
        const thread = threads.get(event.dm_conversation_id) || {
          other,
          events: [],
        };
        thread.events.push(event);
        threads.set(event.dm_conversation_id, thread);
      }
      const latest = [...threads].slice(0, 25);

      const users = new Map<string, any>(
        (response.includes?.users || []).map((u: any) => [u.id, u])
      );
      // People we wrote to who have not answered are not among the senders.
      const missing = latest
        .map(([, t]) => t.other)
        .filter((id) => !users.has(id));
      if (missing.length) {
        const found: any = await client.v2
          .get('users', { ids: missing.join(','), 'user.fields': userFields })
          .catch(() => undefined);
        for (const user of found?.data || []) users.set(user.id, user);
      }

      return latest.map(([id, { other, events }]) => ({
        id,
        participant: {
          id: other,
          name: users.get(other)?.name || users.get(other)?.username || 'Unknown',
          picture: users.get(other)?.profile_image_url,
        },
        updatedAt: events[0].created_at,
        messages: events
          .slice(0, 20)
          .reverse()
          .map((event) => ({
            id: event.id,
            text: event.text || '',
            fromMe: event.sender_id === channel.internalId,
            createdAt: event.created_at,
          })),
      }));
    },
    send: async (recipientId: string, message: string) => {
      await guard(
        client.v2.sendDmToParticipant(recipientId, { text: message })
      );
    },
  };
}
