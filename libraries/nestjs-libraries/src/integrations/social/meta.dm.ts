import { instagramGraphPost } from '@gitroom/nestjs-libraries/integrations/social/instagram.graph';

export const DM_PROVIDERS = [
  'instagram-standalone',
  'instagram',
  'facebook',
] as const;
export type DmProvider = (typeof DM_PROVIDERS)[number];

export const isDmProvider = (value?: string): value is DmProvider =>
  DM_PROVIDERS.includes(value as DmProvider);

/** The three Meta calls comment-to-DM needs, for whichever way the channel was connected. */
export function metaDm(integration: {
  providerIdentifier: DmProvider;
  internalId: string;
  token: string;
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

  return {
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
