import { z } from 'zod';
import type { ShiftyasanClient } from '../client/shiftyasan.js';
import { ShiftyasanApiError } from '../client/shiftyasan.js';
import { asStructured, rosterFor } from '../lib/tool_result.js';
import { formatDroppedConstraints } from './dropped_constraints.js';

/**
 * `solve_shift` MCP tool.
 *
 * The tool that actually runs the shift solver for an AI agent.
 * Calls the public API's `POST /v1/public/solve` (billed, paid via the Bearer api_key).
 *
 * Small and medium problems complete synchronously. Large problems run
 * asynchronously: the API returns 202 + job_id, polled via the `get_solve_job` tool.
 *
 * Billing:
 *   - agents are encouraged to call `validate_shift_input` first
 *   - errors carry the RFC 7807 problem detail and request_id so support
 *     questions are easy to trace
 */

export const solveShiftConfig = {
  title: 'Solve a shift schedule',
  description:
    'Run the Shiftyasan solver on a shift scheduling request payload. ' +
    'Synchronous (returns within ~30 seconds for solver_timeout_seconds <= 30). ' +
    '**Charged** per call: requires SHIFTYASAN_API_KEY with sufficient quota. ' +
    'Tip: call `validate_shift_input` first to confirm the payload shape (free). ' +
    'See https://api.shiftyasan.com/v1/public/openapi.json for the request/response schema.',
  inputSchema: {
    request: z
      .record(z.unknown())
      .describe(
        'The full SolveRequest payload (schedule_period, shifts, duties, employees, constraints, options). ' +
          'Schema: GET <base URL>/v1/public/openapi.json (base URL = SHIFTYASAN_BASE_URL, default https://api.shiftyasan.com).',
      ),
  },
} as const;

export function makeSolveShiftHandler(client: ShiftyasanClient) {
  return async ({ request }: { request: Record<string, unknown> }) => {
    try {
      const { body, dropped } = await client.solve(request);
      const result = body as { status?: string; job_id?: string };
      const lines: string[] = [];
      // Table first: what reaches the user is whatever the model reads first,
      // and models asked to pivot the flat assignments[] array into a grid
      // produce a different layout every time.
      const table = rosterFor(result, request);
      if (table !== null) lines.push(table, '');
      lines.push(JSON.stringify(result, null, 2));
      lines.push(...formatDroppedConstraints(dropped));
      // Large problems return 202 with status "running". Spell out the next step for the agent.
      if (result?.status === 'running' && result?.job_id) {
        lines.push(
          '',
          `This is a large problem, so it was queued for asynchronous solving (typically 2-7 minutes). ` +
            `Call \`get_solve_job\` with job_id "${result.job_id}" after ~15 seconds, and repeat until status is "completed" or "failed".`,
        );
      }
      const structured = asStructured(result);
      return {
        content: [{ type: 'text' as const, text: lines.join('\n') }],
        ...(structured !== undefined ? { structuredContent: structured } : {}),
      };
    } catch (err) {
      return formatError(err);
    }
  };
}

function formatError(err: unknown): {
  isError: true;
  content: Array<{ type: 'text'; text: string }>;
} {
  if (err instanceof ShiftyasanApiError) {
    const lines = [`Shiftyasan API returned ${err.status}: ${err.problem?.title ?? err.message}`];
    if (err.problem?.detail) lines.push('', `Detail: ${err.problem.detail}`);
    // 401 / 402 concern the API key or billing, so add a targeted hint.
    if (err.status === 401) {
      lines.push(
        '',
        'Hint: SHIFTYASAN_API_KEY may be invalid, disabled, or missing. ' +
          'See https://github.com/shiftyasan/mcp-server#setup for how keys are issued.',
      );
    } else if (err.status === 402) {
      lines.push(
        '',
        'Hint: no usage quota left on this API key. ' +
          'See https://github.com/shiftyasan/mcp-server#pricing for how to get more quota.',
      );
    } else if (err.status === 422 && err.problem?.errors) {
      lines.push('', 'Field-level errors:');
      for (const e of err.problem.errors) {
        const path = e.path?.join('.') ?? '<root>';
        lines.push(`  - ${path}: ${e.message ?? e.code ?? 'invalid'}`);
      }
    } else if (err.status === 422 && err.problem?.diagnosis) {
      // No solution: the API diagnoses which constraints would make the problem
      // solvable if removed. Show every candidate so the agent can ask the user
      // which one to loosen.
      const { causes = [] } = err.problem.diagnosis;
      if (causes.length > 0) {
        lines.push(
          '',
          'The constraints contradict each other. Relaxing any one of these should make the schedule solvable ' +
            '(most likely first) — ask the user which one they want to change:',
        );
        for (const c of causes) {
          lines.push(`  - ${c.field ?? c.cause_type ?? 'constraint'}: ${c.message ?? ''}`);
        }
      } else {
        lines.push(
          '',
          'No single constraint explains the contradiction, so several constraints are likely interacting. ' +
            'Ask the user which requirements are flexible, then retry with those relaxed.',
        );
      }
    } else if (err.status === 503) {
      lines.push(
        '',
        'Hint: the upstream solver service is temporarily unavailable. Retry after a few seconds.',
      );
    } else if (err.status === 504) {
      lines.push(
        '',
        'Hint: the solver timed out. Reduce solver_timeout_seconds or simplify constraints.',
      );
    }
    if (err.problem?.request_id) lines.push('', `request_id: ${err.problem.request_id}`);
    return { isError: true, content: [{ type: 'text', text: lines.join('\n') }] };
  }
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: `Unexpected error: ${err instanceof Error ? err.message : String(err)}`,
      },
    ],
  };
}
