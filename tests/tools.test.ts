import { describe, expect, it, vi } from 'vitest';
import { ShiftyasanApiError } from '../src/client/shiftyasan.js';
import { makeGetSolveJobHandler } from '../src/tools/get_solve_job.js';
import { makeSolveShiftHandler } from '../src/tools/solve_shift.js';
import { makeValidateShiftInputHandler } from '../src/tools/validate_shift_input.js';

/**
 * Unit tests for the tool handlers' error-formatting and success paths.
 * The client is mocked so each test controls validate / solve behavior.
 */
function makeStubClient(opts: {
  validate?: () => Promise<unknown>;
  solve?: () => Promise<unknown>;
  getJob?: () => Promise<unknown>;
  /** Constraints the server dropped (equivalent to X-Shiftyasan-Dropped-Constraints). */
  dropped?: string[];
}) {
  // validate/solve are contracted to return {body, dropped}, so wrap the body
  // factory each test supplies (throws still propagate unchanged).
  const wrap = (fn: () => Promise<unknown>) => async () => ({
    body: await fn(),
    dropped: opts.dropped ?? [],
  });
  return {
    validate: vi.fn(wrap(opts.validate ?? (async () => ({ valid: true, schedule_days: 7 })))),
    solve: vi.fn(wrap(opts.solve ?? (async () => ({ job_id: 'abc', status: 'completed' })))),
    getJob: vi.fn(
      opts.getJob ?? (async () => ({ job_id: 'abc', status: 'running', solution: null })),
    ),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe('validate_shift_input handler', () => {
  it('success: returns client.validate output as JSON text', async () => {
    const client = makeStubClient({});
    const handler = makeValidateShiftInputHandler(client);
    const result = await handler({ request: { foo: 'bar' } });
    expect(result.content[0]?.type).toBe('text');
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({
      valid: true,
      schedule_days: 7,
    });
    expect(client.validate).toHaveBeenCalledWith({ foo: 'bar' });
  });

  it('422 problem+json: formats errors[] per field in human-readable form', async () => {
    const apiErr = new ShiftyasanApiError('validation', 422, {
      type: 'https://api.shiftyasan.com/errors/validation',
      title: 'Validation failed',
      detail: 'foo bar baz',
      request_id: 'req_xyz',
      errors: [
        { path: ['shifts', '0', 'staffing_demand'], message: 'length mismatch' },
        { path: ['employees'], message: 'must not be empty' },
      ],
    });
    const client = makeStubClient({
      validate: async () => {
        throw apiErr;
      },
    });
    const handler = makeValidateShiftInputHandler(client);
    const result = await handler({ request: {} });
    expect(result.isError).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/422.*Validation failed/);
    expect(text).toMatch(/foo bar baz/);
    expect(text).toMatch(/shifts\.0\.staffing_demand: length mismatch/);
    expect(text).toMatch(/employees: must not be empty/);
    expect(text).toMatch(/request_id: req_xyz/);
  });
});

describe('solve_shift handler', () => {
  it('success: returns client.solve output as JSON text', async () => {
    const client = makeStubClient({});
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: { x: 1 } });
    const body = JSON.parse((result.content[0] as { text: string }).text);
    expect(body).toEqual({ job_id: 'abc', status: 'completed' });
    expect(client.solve).toHaveBeenCalledWith({ x: 1 });
  });

  it('401: includes a hint about an invalid API key', async () => {
    const apiErr = new ShiftyasanApiError('Unauthorized', 401, { title: 'Unauthorized' });
    const client = makeStubClient({
      solve: async () => {
        throw apiErr;
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    expect(result.isError).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/SHIFTYASAN_API_KEY/);
    expect(text).toMatch(/mcp-server#setup/);
  });

  it('402: includes a billing hint', async () => {
    const apiErr = new ShiftyasanApiError('Payment Required', 402, { title: 'Payment Required' });
    const client = makeStubClient({
      solve: async () => {
        throw apiErr;
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/payment required/i);
    expect(text).toMatch(/quota/);
    expect(text).toMatch(/mcp-server#pricing/);
  });

  it('504: includes a timeout hint', async () => {
    const apiErr = new ShiftyasanApiError('Gateway Timeout', 504, { title: 'Gateway Timeout' });
    const client = makeStubClient({
      solve: async () => {
        throw apiErr;
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/timed out/);
    expect(text).toMatch(/solver_timeout_seconds/);
  });

  it('formats unexpected non-ShiftyasanApiError values as errors too', async () => {
    const client = makeStubClient({
      solve: async () => {
        throw new Error('boom');
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toMatch(/Unexpected error: boom/);
  });
});

describe('validate_shift_input hints (constraint recommendations)', () => {
  it('formats hints as currently-unused supported constraints', async () => {
    const client = makeStubClient({
      validate: async () => ({
        valid: true,
        schedule_days: 7,
        hints: [
          { field: 'constraints.skill_support', hint: 'Beginners can be paired with seniors' },
          { field: 'constraints.fairness_groups', hint: 'Burdensome shifts can be shared fairly' },
        ],
      }),
    });
    const handler = makeValidateShiftInputHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/currently-unused constraints/);
    expect(text).toMatch(/- constraints\.skill_support: Beginners can be paired with seniors/);
    expect(text).toMatch(/- constraints\.fairness_groups: /);
  });

  it('returns JSON only when there are no hints', async () => {
    const client = makeStubClient({});
    const handler = makeValidateShiftInputHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).not.toMatch(/currently-unused/);
    expect(() => JSON.parse(text)).not.toThrow();
  });
});

describe('dropped-constraint warnings (X-Shiftyasan-Dropped-Constraints)', () => {
  it('validate: warns with a workaround when a weekly maximum is dropped', async () => {
    const client = makeStubClient({
      dropped: ['employees.emp_1.working_days_per_week.max'],
    });
    const handler = makeValidateShiftInputHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/NOT applied by the solver/);
    expect(text).toMatch(/Do not tell the user these were honored/);
    expect(text).toMatch(/employees\.emp_1\.working_days_per_week\.max/);
    // Offer a workaround too, so the agent can choose a next step.
    expect(text).toMatch(/working_days_per_month/);
  });

  it('no longer claims avoided_shift is unsupported', async () => {
    // The solver applies avoided_shift now, so the API stops reporting it as dropped.
    // An older deployment that still reports it must not be answered with the stale
    // "the solver has no avoid-this-shift preference" explanation.
    const client = makeStubClient({
      dropped: ['employees.emp_1.preferences.avoided_shift'],
    });
    const handler = makeSolveShiftHandler(client);
    const text = ((await handler({ request: {} })).content[0] as { text: string }).text;
    expect(text).toMatch(/- employees\.emp_1\.preferences\.avoided_shift$/m);
    expect(text).not.toMatch(/avoid this shift/);
  });

  it('solve: lists every dropped input', async () => {
    const client = makeStubClient({
      dropped: [
        'employees.emp_1.working_days_per_week.max',
        'constraints.employee_pairings.require[emp_1,emp_2]',
      ],
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/working_days_per_week\.max — .*only `min` is used/);
    expect(text).toMatch(/employee_pairings\.require.* — .*not forcing them together/);
    expect(text).toMatch(/working_days_per_month/);
  });

  it('still warns for unknown paths (listed without a reason)', async () => {
    const client = makeStubClient({ dropped: ['constraints.some_future_thing'] });
    const handler = makeSolveShiftHandler(client);
    const text = ((await handler({ request: {} })).content[0] as { text: string }).text;
    expect(text).toMatch(/NOT applied by the solver/);
    expect(text).toMatch(/- constraints\.some_future_thing/);
  });

  it('emits no warning when nothing was dropped', async () => {
    const client = makeStubClient({});
    const text = (
      (await makeSolveShiftHandler(client)({ request: {} })).content[0] as { text: string }
    ).text;
    expect(text).not.toMatch(/NOT applied/);
    expect(() => JSON.parse(text)).not.toThrow();
  });
});

describe('solve_shift no-solution diagnosis (422 diagnosis)', () => {
  it('formats causes[] as options for which constraint to loosen', async () => {
    const apiErr = new ShiftyasanApiError('infeasible', 422, {
      type: 'https://api.shiftyasan.com/errors/solver-infeasible',
      title: 'No feasible solution found',
      detail: 'No feasible schedule exists for the given constraints. Likely cause: ...',
      solver_status: 'INFEASIBLE',
      diagnosis: {
        status: 'identified',
        probes: 4,
        causes: [
          {
            cause_type: 'employee_min_days',
            field: 'employees[0].working_days_per_month',
            message: 'Alice needs 7 working days but only 5 are reachable.',
          },
          {
            cause_type: 'consecutive_days',
            field: 'constraints.max_consecutive_working_days',
            message: 'The cap on consecutive working days (2) is too strict.',
          },
        ],
      },
    });
    const client = makeStubClient({
      solve: async () => {
        throw apiErr;
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    expect(result.isError).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/Relaxing any one of these/);
    expect(text).toMatch(/- employees\[0\]\.working_days_per_month: Alice needs 7 working days/);
    expect(text).toMatch(/- constraints\.max_consecutive_working_days: /);
  });

  it('explains that multiple factors interact when no single cause is found', async () => {
    const apiErr = new ShiftyasanApiError('infeasible', 422, {
      title: 'No feasible solution found',
      diagnosis: { status: 'no_cause_identified', probes: 12, causes: [] },
    });
    const client = makeStubClient({
      solve: async () => {
        throw apiErr;
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/several constraints are likely interacting/);
  });
});

describe('get_solve_job no-solution diagnosis', () => {
  it('reads out relaxation candidates for failed + no_solution + diagnosis', async () => {
    const client = makeStubClient({
      getJob: async () => ({
        job_id: 'abc',
        status: 'failed',
        solution: null,
        error: {
          code: 'no_solution',
          solver_status: 'INFEASIBLE',
          diagnosis: {
            status: 'identified',
            probes: 3,
            causes: [
              {
                cause_type: 'shift_demand',
                field: 'shifts[].staffing_demand',
                message: 'Shift staffing minimums exceed what the workforce can cover.',
              },
            ],
          },
        },
      }),
    });
    const handler = makeGetSolveJobHandler(client);
    const result = await handler({ job_id: 'abc' });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/Relaxing any one of these/);
    expect(text).toMatch(/- shifts\[\]\.staffing_demand: Shift staffing minimums/);
  });

  it('omits the diagnosis guidance when completed', async () => {
    const client = makeStubClient({
      getJob: async () => ({ job_id: 'abc', status: 'completed', solution: { assignments: [] } }),
    });
    const handler = makeGetSolveJobHandler(client);
    const result = await handler({ job_id: 'abc' });
    const text = (result.content[0] as { text: string }).text;
    expect(text).not.toMatch(/Relaxing any one/);
  });
});

describe('solve_shift asynchronous path (202)', () => {
  it('appends guidance to get_solve_job when status=running with a job_id', async () => {
    const client = makeStubClient({
      solve: async () => ({ job_id: 'job_123', status: 'running', solution: null }),
    });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/get_solve_job/);
    expect(text).toMatch(/job_123/);
  });

  it('appends no guidance when the solve completed synchronously', async () => {
    const client = makeStubClient({});
    const handler = makeSolveShiftHandler(client);
    const result = await handler({ request: {} });
    const text = (result.content[0] as { text: string }).text;
    expect(text).not.toMatch(/get_solve_job/);
  });
});

describe('get_solve_job handler', () => {
  it('running: appends a re-poll hint', async () => {
    const client = makeStubClient({});
    const handler = makeGetSolveJobHandler(client);
    const result = await handler({ job_id: 'abc' });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/running/);
    expect(text).toMatch(/call `get_solve_job` again/);
    expect(client.getJob).toHaveBeenCalledWith('abc');
  });

  it('completed: returns the result as JSON', async () => {
    const client = makeStubClient({
      getJob: async () => ({
        job_id: 'abc',
        status: 'completed',
        solution: { assignments: [] },
        usage: { units_consumed: 32, units_remaining: 470 },
      }),
    });
    const handler = makeGetSolveJobHandler(client);
    const result = await handler({ job_id: 'abc' });
    const text = (result.content[0] as { text: string }).text;
    expect(JSON.parse(text)).toMatchObject({ status: 'completed' });
  });

  it('404: hints at a wrong job_id or another account', async () => {
    const client = makeStubClient({
      getJob: async () => {
        throw new ShiftyasanApiError('not found', 404, { title: 'Job not found' });
      },
    });
    const handler = makeGetSolveJobHandler(client);
    const result = await handler({ job_id: 'nope' });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toMatch(/job_id may be wrong/);
  });
});

describe('rendered roster + structuredContent (parity with the hosted MCP endpoint)', () => {
  const solvedBody = {
    job_id: 'abc',
    status: 'completed',
    solution: {
      assignments: [
        { employee_id: 'e1', date: '2026-05-01', shift_id: 'early' },
        { employee_id: 'e1', date: '2026-05-02', shift_id: '0' },
      ],
      shortages: [],
    },
  };

  it('solve: puts the roster table before the JSON and labels it from the request', async () => {
    const client = makeStubClient({ solve: async () => solvedBody });
    const handler = makeSolveShiftHandler(client);
    const result = await handler({
      request: {
        shifts: [{ id: 'early', name: 'Early' }],
        employees: [{ id: 'e1', name: 'Sato' }],
      },
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text.indexOf('| Staff |')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('| Staff |')).toBeLessThan(text.indexOf('"job_id"'));
    expect(text).toContain('| Sato | Early | — | 1 |');
    // The JSON serialization must survive alongside the table (backwards
    // compatibility for clients that only read text).
    expect(text).toContain('"status": "completed"');
  });

  it('solve: attaches the response body as structuredContent', async () => {
    const client = makeStubClient({ solve: async () => solvedBody });
    const handler = makeSolveShiftHandler(client);
    const result = (await handler({ request: {} })) as { structuredContent?: unknown };
    expect(result.structuredContent).toEqual(solvedBody);
  });

  it('get_solve_job: renders the table with id labels and attaches structuredContent', async () => {
    const client = makeStubClient({ getJob: async () => solvedBody });
    const handler = makeGetSolveJobHandler(client);
    const result = (await handler({ job_id: 'abc' })) as {
      content: Array<{ text: string }>;
      structuredContent?: unknown;
    };
    expect(result.content[0]!.text).toContain('| e1 | early | — | 1 |');
    expect(result.structuredContent).toEqual(solvedBody);
  });

  it('validate: attaches structuredContent without any table', async () => {
    const client = makeStubClient({});
    const handler = makeValidateShiftInputHandler(client);
    const result = (await handler({ request: {} })) as {
      content: Array<{ text: string }>;
      structuredContent?: unknown;
    };
    expect(result.structuredContent).toEqual({ valid: true, schedule_days: 7 });
    expect(result.content[0]!.text).not.toContain('| Staff |');
  });

  it('errors carry no structuredContent', async () => {
    const client = makeStubClient({
      solve: async () => {
        throw new ShiftyasanApiError('boom', 500, { title: 'Internal' });
      },
    });
    const handler = makeSolveShiftHandler(client);
    const result = (await handler({ request: {} })) as { structuredContent?: unknown };
    expect(result.structuredContent).toBeUndefined();
  });
});
