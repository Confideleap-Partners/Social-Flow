import { TwitterApi } from 'twitter-api-v2';

// Comment replies for platforms with no usable comment webhook: SocialFlow asks for new comments on a timer.
// X sends a real DM. Threads and LinkedIn Pages have no DM API, so their "private reply" is a public one.
export const POLLED_PROVIDERS = ['x', 'threads', 'linkedin-page'] as const;
export type PolledProvider = (typeof POLLED_PROVIDERS)[number];

export const isPolledProvider = (value?: string): value is PolledProvider =>
  POLLED_PROVIDERS.includes(value as PolledProvider) &&
  // X bills every read and DM to the app, so it is switched on deliberately.
  (value !== 'x' || process.env.X_DM_AUTOMATION === 'true');

export interface PolledComment {
  commentId: string;
  mediaId: string;
  commenterId: string;
  username?: string;
  text: string;
  timestamp: number;
}

interface Channel {
  providerIdentifier: PolledProvider;
  internalId: string;
  token: string;
  profile?: string | null;
}

const seconds = (value?: string | number) =>
  Math.floor(new Date(value || Date.now()).getTime() / 1000);

async function call(url: string, init: RequestInit = {}): Promise<any> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  const json: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(
      new Error(
        json?.error?.message || json?.message || 'Platform request failed'
      ),
      { status: response.status }
    );
  }
  return json;
}

function x(channel: Channel) {
  const [accessToken, accessSecret] = channel.token.split(':');
  const client = new TwitterApi({
    appKey: process.env.X_API_KEY!,
    appSecret: process.env.X_API_SECRET!,
    accessToken,
    accessSecret,
  });
  // twitter-api-v2 reports the HTTP status as `code`.
  const guard = <T>(promise: Promise<T>) =>
    promise.catch((error: any) => {
      throw Object.assign(new Error(error?.data?.detail || error?.message), {
        status: error?.code,
      });
    });

  return {
    comments: async (mediaId: string): Promise<PolledComment[]> => {
      const response = await guard(
        client.v2.get('tweets/search/recent', {
          query: `conversation_id:${mediaId} is:reply -from:${channel.internalId}`,
          max_results: 100,
          'tweet.fields': 'created_at,author_id',
          expansions: 'author_id',
          'user.fields': 'username',
        })
      );
      const names = new Map<string, string>(
        (response.includes?.users || []).map((u: any) => [u.id, u.username])
      );
      return (response.data || []).map((tweet: any) => ({
        commentId: tweet.id,
        mediaId,
        commenterId: tweet.author_id,
        username: names.get(tweet.author_id),
        text: tweet.text,
        timestamp: seconds(tweet.created_at),
      }));
    },
    // The X app needs "Read, write and Direct Messages" permission; the person must accept DMs.
    privateReply: (_commentId: string, message: string, commenterId?: string) =>
      guard(client.v2.sendDmToParticipant(commenterId!, { text: message })),
    publicReply: (commentId: string, message: string) =>
      guard(client.v2.reply(message, commentId)),
  };
}

function threads(channel: Channel) {
  const graph = 'https://graph.threads.net/v1.0';
  const auth = { Authorization: `Bearer ${channel.token}` };
  return {
    comments: async (mediaId: string): Promise<PolledComment[]> => {
      const json = await call(
        `${graph}/${encodeURIComponent(
          mediaId
        )}/replies?fields=id,text,timestamp,username&reverse=true`,
        { headers: auth }
      );
      return (json.data || [])
        .filter((r: any) => r.username && r.username !== channel.profile)
        .map((r: any) => ({
          commentId: r.id,
          mediaId,
          // Threads gives no user id on replies; the username identifies the person.
          commenterId: r.username,
          username: r.username,
          text: r.text || '',
          timestamp: seconds(r.timestamp),
        }));
    },
    privateReply: async (commentId: string, message: string) => {
      const params = new URLSearchParams({
        media_type: 'TEXT',
        text: message,
        reply_to_id: commentId,
      });
      const draft = await call(
        `${graph}/${channel.internalId}/threads?${params}`,
        { method: 'POST', headers: auth }
      );
      await call(
        `${graph}/${channel.internalId}/threads_publish?creation_id=${draft.id}`,
        { method: 'POST', headers: auth }
      );
    },
    // The reply above is already public; a second one would be noise.
    publicReply: async () => undefined,
  };
}

function linkedinPage(channel: Channel) {
  const api = 'https://api.linkedin.com/rest/socialActions';
  const actor = `urn:li:organization:${channel.internalId}`;
  const headers = {
    'LinkedIn-Version': '202601',
    'X-Restli-Protocol-Version': '2.0.0',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${channel.token}`,
  };
  // A comment id that carries its post: urn:li:comment:(<post urn>,<id>)
  const postOf = (commentUrn: string) =>
    commentUrn.slice(commentUrn.indexOf('(') + 1, commentUrn.lastIndexOf(','));
  return {
    comments: async (mediaId: string): Promise<PolledComment[]> => {
      const json = await call(
        `${api}/${encodeURIComponent(mediaId)}/comments?count=100`,
        { headers }
      );
      return (json.elements || [])
        .filter((c: any) => c.actor && c.actor !== actor)
        .map((c: any) => ({
          commentId:
            c.commentUrn ||
            c.$URN ||
            `urn:li:comment:(${c.object || mediaId},${c.id})`,
          mediaId,
          commenterId: c.actor,
          text: c.message?.text || '',
          timestamp: seconds(c.created?.time),
        }));
    },
    privateReply: (commentId: string, message: string) =>
      call(`${api}/${encodeURIComponent(commentId)}/comments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          actor,
          object: postOf(commentId),
          parentComment: commentId,
          message: { text: message },
        }),
      }),
    publicReply: async () => undefined,
  };
}

export function polledDm(channel: Channel) {
  return { x, threads, 'linkedin-page': linkedinPage }[
    channel.providerIdentifier
  ](channel);
}
