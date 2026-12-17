import {
  ListAuthError,
  RateLimited,
} from '@gitroom/nestjs-libraries/integrations/external-posts';
import { AnalyticsData } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

/* Helpers shared by the providers on Meta's Graph API (Instagram, Facebook, Threads). */

// Meta Graph error codes: 4/17/32/613 and 80000-80014 are rate limits, 190 is an invalid or expired token, 10 and 200-299 are permissions.
export function metaError(status: number, json: any): Error | undefined {
  const e = json?.error;
  if (
    status === 429 ||
    [4, 17, 32, 613].includes(e?.code) ||
    (e?.code >= 80000 && e?.code <= 80014)
  )
    return new RateLimited(e?.message || 'rate limited');
  if (e?.code === 190 || e?.code === 10 || (e?.code >= 200 && e?.code < 300))
    return new ListAuthError(e?.message || 'not allowed');
  if (e || status >= 400)
    return new Error(`Graph error ${status}: ${e?.message ?? 'unknown'}`);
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
export const metaDate = (s: string) =>
  new Date(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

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
