import {
  instagramGraphGet,
  instagramGraphPost,
} from '@gitroom/nestjs-libraries/integrations/social/instagram.graph';

export const DM_PROVIDERS = [
  'instagram-standalone',
  'instagram',
  'facebook',
] as const;
export type DmProvider = (typeof DM_PROVIDERS)[number];

export const isDmProvider = (value?: string): value is DmProvider =>
  DM_PROVIDERS.includes(value as DmProvider);

export interface DmConversation {
  id: string;
  participant: { id: string; name: string; picture?: string };
  updatedAt: string;
  /** Oldest first. */
  messages: Array<{
    id: string;
    text: string;
    fromMe: boolean;
    createdAt: string;
  }>;
}

/** The Meta messaging calls (comment-to-DM and the inbox), for whichever way the channel was connected. */
export function metaDm(integration: {
  providerIdentifier: DmProvider;
  internalId: string;
  token: string;
  profile?: string | null;
}) {
  const { providerIdentifier, internalId } = integration;
  const standalone = providerIdentifier === 'instagram-standalone';
  const host = standalone
    ? 'https://graph.instagram.com/v21.0'
    : 'https://graph.facebook.com/v20.0';
  // Facebook-login Instagram keeps "pageToken___userToken"; the Page token is the one that messages.
  const token = integration.token.split('___')[0];
  const post = (path: string, body?: unknown) =>
    instagramGraphPost(`${host}/${path}`, token, body);

  // Meta names the business by id or by username, depending on the API.
  const isMe = (user?: { id?: string; username?: string }) =>
    user?.id === internalId ||
    (!!integration.profile && user?.username === integration.profile);

  return {
    // Meta returns at most 20 messages' contents per conversation.
    conversations: async (): Promise<DmConversation[]> => {
      const platform =
        providerIdentifier === 'facebook' ? 'messenger' : 'instagram';
      const fields =
        'participants,updated_time,messages.limit(20){id,message,from,created_time}';
      const json: any = await instagramGraphGet(
        `${host}/me/conversations?platform=${platform}&limit=25&fields=${fields}`,
        token
      );
      const list: DmConversation[] = (json.data || []).flatMap((c: any) => {
        const other = (c.participants?.data || []).find((p: any) => !isMe(p));
        if (!other) return [];
        return [
          {
            id: c.id,
            participant: {
              id: other.id,
              name: other.name || other.username || 'Unknown',
            },
            updatedAt: c.updated_time,
            messages: (c.messages?.data || [])
              .map((msg: any) => ({
                id: msg.id,
                text: msg.message || '',
                fromMe: isMe(msg.from),
                createdAt: msg.created_time,
              }))
              .reverse(),
          },
        ];
      });
      // ponytail: one profile call per conversation on every refresh; cache by person if Meta's limits bite.
      await Promise.all(
        list.map(async ({ participant }) => {
          const profile: any = await instagramGraphGet(
            `${host}/${encodeURIComponent(participant.id)}?fields=profile_pic`,
            token
          ).catch(() => undefined);
          if (profile?.profile_pic) participant.picture = profile.profile_pic;
        })
      );
      return list;
    },
    // Meta accepts this only within 24 hours of the person's last message.
    send: (recipientId: string, message: string) =>
      post(`${internalId}/messages`, {
        recipient: { id: recipientId },
        message: { text: message },
      }),
    // Standalone subscribes the account; the others subscribe the Page behind the token.
    subscribe: () =>
      post(
        standalone
          ? `${internalId}/subscribed_apps?subscribed_fields=comments`
          : 'me/subscribed_apps?subscribed_fields=feed'
      ),
    // One per comment, within 7 days of it.
    privateReply: (commentId: string, message: string) =>
      post(`${internalId}/messages`, {
        recipient: { comment_id: commentId },
        message: { text: message },
      }),
    publicReply: (commentId: string, message: string) =>
      post(
        `${encodeURIComponent(commentId)}/${
          providerIdentifier === 'facebook' ? 'comments' : 'replies'
        }`,
        { message }
      ),
  };
}
