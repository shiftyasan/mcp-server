import { describe, expect, it } from 'vitest';
import { ShiftyasanApiError, ShiftyasanClient } from '../src/client/shiftyasan.js';

const stubEnv = {
  apiKey: `sk_test_${'0'.repeat(64)}`,
  baseUrl: 'https://api.test.example',
};

/**
 * Injects fetch to mock HTTP traffic.
 * Verifies that the Authorization header is attached, that the JSON body is
 * forwarded, and that RFC 7807 problem+json maps to ShiftyasanApiError.
 */
function makeStubFetch(
  responses: Array<{
    status: number;
    body: unknown;
    contentType?: string;
  }>,
): { fetchImpl: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    const r = responses[i++];
    if (!r) throw new Error('stub fetch exhausted');
    const headers = new Headers({ 'content-type': r.contentType ?? 'application/json' });
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), {
      status: r.status,
      headers,
    });
  };
  return { fetchImpl, calls };
}

describe('ShiftyasanClient', () => {
  it('validate: calls POST /v1/public/solve/validate with a Bearer token', async () => {
    const { fetchImpl, calls } = makeStubFetch([
      { status: 200, body: { valid: true, schedule_days: 7 } },
    ]);
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    const result = await client.validate({ schedule_period: { start_date: '2026-05-01' } });
    // validate/solve return the body plus dropped (X-Shiftyasan-Dropped-Constraints).
    expect(result).toEqual({ body: { valid: true, schedule_days: 7 }, dropped: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.test.example/v1/public/solve/validate');
    const headers = (calls[0]!.init?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${stubEnv.apiKey}`);
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('parses X-Shiftyasan-Dropped-Constraints into dropped', async () => {
    // The public schema is wider than the solver, so the server may accept a
    // request and still drop parts of it. Without reading the header an agent
    // would wrongly assume everything was applied.
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ valid: true }), {
        status: 200,
        headers: new Headers({
          'content-type': 'application/json',
          'X-Shiftyasan-Dropped-Constraints':
            'employees.emp_1.working_days_per_week.max, employees.emp_2.working_days_per_week.max',
        }),
      });
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    const result = await client.validate({});
    // Normalize the comma-separated value and surrounding whitespace into an array.
    expect(result.dropped).toEqual([
      'employees.emp_1.working_days_per_week.max',
      'employees.emp_2.working_days_per_week.max',
    ]);
  });

  it('returns an empty dropped array when the header is absent', async () => {
    const { fetchImpl } = makeStubFetch([{ status: 200, body: { valid: true } }]);
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    expect((await client.validate({})).dropped).toEqual([]);
  });

  it('solve: calls POST /v1/public/solve with a JSON body', async () => {
    const { fetchImpl, calls } = makeStubFetch([
      { status: 200, body: { job_id: 'abc', status: 'completed' } },
    ]);
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    const payload = { foo: 'bar' };
    const result = await client.solve(payload);
    expect(result).toEqual({ body: { job_id: 'abc', status: 'completed' }, dropped: [] });
    expect(calls[0]!.url).toBe('https://api.test.example/v1/public/solve');
    expect(calls[0]!.init?.body).toBe(JSON.stringify(payload));
  });

  it('maps 4xx problem+json to ShiftyasanApiError and keeps the details', async () => {
    const { fetchImpl } = makeStubFetch([
      {
        status: 422,
        contentType: 'application/problem+json',
        body: {
          type: 'https://api.shiftyasan.com/errors/validation',
          title: 'Validation failed',
          status: 422,
          detail: 'staffing_demand length mismatch',
          request_id: 'req_xyz',
          errors: [
            {
              path: ['shifts', '0', 'staffing_demand'],
              message: 'length must equal schedule_days',
            },
          ],
        },
      },
    ]);
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    await expect(client.solve({ x: 1 })).rejects.toMatchObject({
      name: 'ShiftyasanApiError',
      status: 422,
      problem: {
        type: 'https://api.shiftyasan.com/errors/validation',
        request_id: 'req_xyz',
      },
    });
  });

  it('wraps network errors in ShiftyasanApiError(status=0)', async () => {
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    try {
      await client.validate({});
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ShiftyasanApiError);
      const e = err as ShiftyasanApiError;
      expect(e.status).toBe(0);
      expect(e.message).toMatch(/Network error/);
    }
  });

  it('wraps a timeout AbortError in ShiftyasanApiError(status=0)', async () => {
    const fetchImpl = (async (_url: unknown, init: RequestInit) => {
      // fetch throws AbortError once the signal is aborted.
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    }) as unknown as typeof fetch;
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl, timeoutMs: 10 });
    await expect(client.solve({})).rejects.toMatchObject({
      name: 'ShiftyasanApiError',
      status: 0,
    });
  });

  it('maps 5xx to ShiftyasanApiError as well', async () => {
    const { fetchImpl } = makeStubFetch([
      {
        status: 503,
        contentType: 'application/problem+json',
        body: { title: 'Upstream temporarily unavailable', status: 503 },
      },
    ]);
    const client = new ShiftyasanClient({ env: stubEnv, fetchImpl });
    await expect(client.solve({})).rejects.toMatchObject({ status: 503 });
  });
});
