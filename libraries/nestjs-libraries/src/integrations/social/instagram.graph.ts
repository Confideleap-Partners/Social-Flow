// Meta's codes for "slow down"; they arrive as HTTP 400, so they are told apart here.
const RATE_LIMIT_CODES = [4, 17, 32, 613, 80002];

export class InstagramGraphError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

// Plain fetch on purpose: the caller owns retries, a message must never be resent by a helper.
async function instagramGraph(
  method: 'GET' | 'POST',
  url: string,
  accessToken: string,
  body?: unknown
): Promise<unknown> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const json: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    const limited =
      response.status === 429 || RATE_LIMIT_CODES.includes(json?.error?.code);
    throw new InstagramGraphError(
      json?.error?.message || 'Instagram request failed',
      limited ? 429 : response.status
    );
  }
  return json;
}

export const instagramGraphPost = (
  url: string,
  accessToken: string,
  body?: unknown
) => instagramGraph('POST', url, accessToken, body);

export const instagramGraphGet = (url: string, accessToken: string) =>
  instagramGraph('GET', url, accessToken);
