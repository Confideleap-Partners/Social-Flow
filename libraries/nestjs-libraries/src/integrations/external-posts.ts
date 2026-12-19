import { AnalyticsData } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

/* Posts a channel already has on its platform, listed so they can be synced next to the ones Postiz published. */

export interface ExternalPostItem {
  platformPostId: string;
  /** Other IDs the same post may have been saved under in Post.releaseId. */
  altIds?: string[];
  url?: string;
  content: string;
  mediaType?: 'image' | 'video' | 'carousel' | 'text' | 'link';
  thumbnail?: string;
  publishedAt: Date;
  /** Only what the listing returns for free; full metrics come from postAnalytics. */
  metrics?: AnalyticsData[];
}

export interface ListPostsResult {
  posts: ExternalPostItem[];
  /** Absent = no more pages (or the next page is older than `since`). */
  next?: string;
}

/** The platform asked us to slow down. The sync pauses the whole provider; it never touches the channel. */
export class RateLimited extends Error {}
/** The platform refused the token or the permission. The sync records it; it never flags the channel for reconnect. */
export class ListAuthError extends Error {}

/** A running total for one metric as the stored analytics shape, or nothing when the platform did not give a number. */
export const countMetric = (
  label: string,
  value: unknown,
  date: Date
): AnalyticsData[] =>
  typeof value === 'number'
    ? [
        {
          label,
          data: [
            { total: String(value), date: date.toISOString().slice(0, 10) },
          ],
          percentageChange: 0,
        },
      ]
    : [];

/** The typed error a platform's answer means for the sync: slow down (429, or the platform says it is a quota), refused (401, 403) or payment needed (402: the platform account has no plan or credits for reads), anything else a plain error. */
export function listErrorFrom(
  status: number | undefined,
  message: string,
  rateLimited = false
): Error {
  if (rateLimited || status === 429) return new RateLimited(message);
  if (status === 402)
    return new ListAuthError(
      `Payment required (402): the platform account needs a plan or credits that allow reading posts. ${message}`
    );
  if (status === 401 || status === 403) return new ListAuthError(message);
  return new Error(message);
}

/** A GET that answers with the JSON body, or throws the typed error for a refusal or a limit. For platforms that do not use Meta's Graph API. */
export async function listGet(
  url: string,
  headers: Record<string, string> = {}
): Promise<any> {
  const res = await fetch(url, { headers });
  const json = await res.json().catch(() => ({}));
  if (!res.ok)
    throw listErrorFrom(
      res.status,
      json?.message ?? json?.error_description ?? `HTTP ${res.status}`
    );
  return json;
}
