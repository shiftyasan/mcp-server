/**
 * Shiftyasan public API client.
 *
 * A thin wrapper around the public API (https://api.shiftyasan.com/v1/public/*).
 * Attaches the `Authorization: Bearer` header and maps RFC 7807 (problem+json)
 * error responses to human-readable Errors.
 *
 * The only dependency is the standard `fetch` (global on Node 20+).
 */

import type { ShiftyasanEnv } from '../lib/env.js';

/** RFC 7807 problem+json response body. */
interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  request_id?: string;
  errors?: Array<{ path?: string[]; message?: string; code?: string }>;
  /** CP-SAT status when no solution exists (type=.../solver-infeasible). */
  solver_status?: string;
  /**
   * Automatic diagnosis of why no solution exists. The API re-solves with one
   * hard constraint removed at a time and reports the constraints whose removal
   * makes the problem solvable, most likely first.
   * Absent when diagnosis is disabled or could not isolate a cause.
   */
  diagnosis?: {
    status?: string;
    causes?: Array<{ cause_type?: string; field?: string; message?: string }>;
    probes?: number;
  };
}

/**
 * A 2xx response: the body, plus the constraints the server accepted but could
 * not pass through to the solver.
 *
 * The public schema is more expressive than the solver, so some inputs are
 * dropped during translation (for example a weekly maximum, of which only the
 * minimum is used). The API reports this honestly via the
 * `X-Shiftyasan-Dropped-Constraints` header, but an agent that never reads it
 * only sees "200 OK" and may tell the user that everything they asked for was
 * applied when it was not.
 */
export interface ApiResult {
  body: unknown;
  /** Paths that were dropped (e.g. "employees.emp_1.working_days_per_week.max"). Empty if none. */
  dropped: string[];
}

/** Normalize the comma-separated `X-Shiftyasan-Dropped-Constraints` header into an array. */
function parseDropped(response: Response): string[] {
  const raw = response.headers.get('x-shiftyasan-dropped-constraints');
  if (!raw) return [];
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

/**
 * Error representing a problem response (4xx / 5xx) from the public API.
 * MCP tools catch this and turn it into a human-readable message.
 */
export class ShiftyasanApiError extends Error {
  override readonly cause?: unknown;
  constructor(
    message: string,
    public readonly status: number,
    public readonly problem?: ProblemDetails,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'ShiftyasanApiError';
    this.cause = cause;
  }
}

export interface ShiftyasanClientOptions {
  env: ShiftyasanEnv;
  /** fetch implementation override (for tests). */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds. Default: 60_000. */
  timeoutMs?: number;
}

export class ShiftyasanClient {
  private readonly env: ShiftyasanEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: ShiftyasanClientOptions) {
    this.env = opts.env;
    // Resolve through globalThis.fetch so Node 18+ picks up the global fetch,
    // while older runtimes get a descriptive Error instead of a bare
    // `ReferenceError: fetch is not defined`.
    const resolved = opts.fetchImpl ?? globalThis.fetch;
    if (typeof resolved !== 'function') {
      throw new Error(
        'No fetch implementation available. Node 18+ provides global fetch; ' +
          'on older Node, upgrade to Node 20+ or pass `fetchImpl` explicitly.',
      );
    }
    this.fetchImpl = resolved;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  /** POST /v1/public/solve/validate (free, not billed). */
  async validate(payload: unknown): Promise<ApiResult> {
    return this.post('/v1/public/solve/validate', payload);
  }

  /** POST /v1/public/solve (billed, paid via the Bearer api_key). Large problems return 202 + job_id. */
  async solve(payload: unknown): Promise<ApiResult> {
    return this.post('/v1/public/solve', payload);
  }

  /** GET /v1/public/solve/jobs/:id (poll an asynchronous job, free). */
  async getJob(jobId: string): Promise<unknown> {
    return (await this.request(`/v1/public/solve/jobs/${encodeURIComponent(jobId)}`, 'GET')).body;
  }

  private async post(path: string, body: unknown): Promise<ApiResult> {
    return this.request(path, 'POST', body);
  }

  private async request(path: string, method: 'GET' | 'POST', body?: unknown): Promise<ApiResult> {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.env.apiKey}`,
        // Adding X-Request-Id makes it easier to correlate with server logs (optional).
        'User-Agent': 'shiftyasan-mcp-server/0.1.0',
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      response = await this.fetchImpl(`${this.env.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      // Network failure or timeout.
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new ShiftyasanApiError(
        isAbort
          ? `Request to ${path} timed out after ${this.timeoutMs}ms`
          : `Network error reaching ${this.env.baseUrl}${path}`,
        0,
        undefined,
        err,
      );
    } finally {
      clearTimeout(timeoutHandle);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.startsWith('application/json');
    const isProblem = contentType.startsWith('application/problem+json');

    if (response.ok) {
      if (!isJson) {
        throw new ShiftyasanApiError(
          `Unexpected non-JSON 2xx response (content-type=${contentType})`,
          response.status,
        );
      }
      return { body: (await response.json()) as unknown, dropped: parseDropped(response) };
    }

    // Error response: pull out the details when it is problem+json.
    let problem: ProblemDetails | undefined;
    if (isProblem || isJson) {
      try {
        problem = (await response.json()) as ProblemDetails;
      } catch {
        // Even if the body is malformed we still want to surface the status.
      }
    }
    const detail = problem?.detail ?? problem?.title ?? response.statusText;
    throw new ShiftyasanApiError(
      `Shiftyasan API ${response.status}: ${detail}`,
      response.status,
      problem,
    );
  }
}
