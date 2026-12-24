import { AsyncLocalStorage } from 'async_hooks';
import { randomBytes } from 'crypto';
import { format } from 'util';

// The same ids and headers SocialFlow's tracekit uses (it needs Node 24, so it cannot be a dependency here):
// x-request-id "cp_<ULID>" and a W3C traceparent.
export interface Trace {
  request_id: string;
  trace_id: string;
}

const store = new AsyncLocalStorage<Trace>();
const REQUEST_ID = /^(cp|req)_[0-9A-HJKMNP-TV-Z]{26}$/;
const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;
const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function newRequestId(now = Date.now()): string {
  let time = '';
  for (let i = 0, t = now; i < 10; i++, t = Math.floor(t / 32)) {
    time = BASE32[t % 32] + time;
  }
  return `cp_${time}${Array.from(randomBytes(16), (b) => BASE32[b % 32]).join('')}`;
}

/** Keeps the caller's ids when they are well formed, otherwise starts new ones. */
export function traceFrom(headers: Record<string, unknown> = {}): Trace {
  const id = String(headers['x-request-id'] ?? '');
  const parent = TRACEPARENT.exec(String(headers['traceparent'] ?? ''));
  return {
    request_id: REQUEST_ID.test(id) ? id : newRequestId(),
    trace_id: parent?.[1] ?? randomBytes(16).toString('hex'),
  };
}

export const runWithTrace = <T>(trace: Trace, fn: () => T): T => store.run(trace, fn);
export const currentTrace = (): Trace | undefined => store.getStore();

/** For calls to our own services only. */
export function traceHeaders(trace: Trace = currentTrace() ?? traceFrom()): Record<string, string> {
  return {
    'x-request-id': trace.request_id,
    traceparent: `00-${trace.trace_id}-${randomBytes(8).toString('hex')}-01`,
  };
}

let patched = false;
/** Every console line written while handling a traced request ends with its ids. */
export function traceConsole(): void {
  if (patched) return;
  patched = true;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const write = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      const trace = currentTrace();
      if (!trace) return write(...args);
      write(`${format(...args)} request_id=${trace.request_id} trace_id=${trace.trace_id}`);
    };
  }
}

/** Express middleware: one traced context and one access line per request. */
export function traceRequests(service: string) {
  traceConsole();
  return (req: any, res: any, next: () => void) => {
    const trace = traceFrom(req.headers);
    const started = Date.now();
    res.setHeader('x-request-id', trace.request_id);
    res.on('finish', () => {
      process.stdout.write(
        `${JSON.stringify({
          time: new Date().toISOString(),
          level: res.statusCode >= 500 ? 'error' : 'info',
          service,
          ...trace,
          method: req.method,
          // No query string: it can carry OAuth codes and tokens.
          path: String(req.originalUrl || req.url).split('?')[0],
          status: res.statusCode,
          duration_ms: Date.now() - started,
        })}\n`
      );
    });
    runWithTrace(trace, next);
  };
}
