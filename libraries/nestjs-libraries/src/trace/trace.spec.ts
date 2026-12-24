import { runWithTrace, traceFrom, traceHeaders } from './trace';

describe('trace', () => {
  it('keeps well formed ids from the caller and replaces bad ones', () => {
    const id = `cp_${'0'.repeat(26)}`;
    const trace = traceFrom({ 'x-request-id': id, traceparent: `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01` });
    expect(trace).toEqual({ request_id: id, trace_id: 'a'.repeat(32) });
    expect(traceFrom({ 'x-request-id': 'nope' }).request_id).toMatch(/^cp_[0-9A-Z]{26}$/);
  });

  it('passes the running trace on to the next service', () => {
    const trace = traceFrom();
    const headers = runWithTrace(trace, () => traceHeaders());
    expect(headers['x-request-id']).toBe(trace.request_id);
    expect(headers.traceparent).toContain(trace.trace_id);
  });
});
