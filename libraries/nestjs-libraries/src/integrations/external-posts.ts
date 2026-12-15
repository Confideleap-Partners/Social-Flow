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

// Meta Graph error codes: 4/17/32/613 and 80000-80014 are rate limits, 190 is an invalid or expired token, 10 and 200-299 are permissions.
export function metaError(status: number, json: any): Error | undefined {
  const e = json?.error;
  if (status === 429 || [4, 17, 32, 613].includes(e?.code) || (e?.code >= 80000 && e?.code <= 80014)) return new RateLimited(e?.message || 'rate limited');
  if (e?.code === 190 || e?.code === 10 || (e?.code >= 200 && e?.code < 300)) return new ListAuthError(e?.message || 'not allowed');
  if (e || status >= 400) return new Error(`Graph error ${status}: ${e?.message ?? 'unknown'}`);
  return undefined;
}

export async function metaGet(url: string): Promise<any> {
  const res = await fetch(url);
  const json = await res.json().catch(() => ({}));
  const err = metaError(res.status, json);
  if (err) throw err;
  return json;
}

// Meta timestamps look like 2026-01-02T10:00:00+0000, which not every runtime parses.
export const metaDate = (s: string) => new Date(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

export const countMetric = (label: string, value: unknown, date: Date): AnalyticsData[] =>
  typeof value === 'number'
    ? [{ label, data: [{ total: String(value), date: date.toISOString().slice(0, 10) }], percentageChange: 0 }]
    : [];
