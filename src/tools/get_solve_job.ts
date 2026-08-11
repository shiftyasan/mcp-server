import { z } from 'zod';
import type { ShiftyasanClient } from '../client/shiftyasan.js';
import { ShiftyasanApiError } from '../client/shiftyasan.js';
import { asStructured, rosterFor } from '../lib/tool_result.js';

/**
 * `get_solve_job` MCP tool.
 *
 * Large problems (roughly 25+ employees) run asynchronously: `solve_shift`
 * returns 202 + job_id. This tool polls such a job to completion (free, not billed).
 * status: "running" → poll again after ~15 seconds / "completed" → solution + usage /
 * "failed" → error.code (for example no_solution).
 */

export const getSolveJobConfig = {
  title: 'Poll an asynchronous solve job',
  description:
    'Check the status of an asynchronous solve job created by `solve_shift` (202 response with job_id). ' +
    'Free of charge. status "running" means the solver is still working — wait ~15 seconds and call again ' +
    '(large problems typically finish within 2–7 minutes). "completed" includes the solution and usage; ' +
    '"failed" includes error.code (e.g. no_solution).',
  inputSchema: {
    job_id: z.string().min(1).describe('The job_id returned by solve_shift (202 async response).'),
  },
} as const;

export function makeGetSolveJobHandler(client: ShiftyasanClient) {
  return async ({ job_id }: { job_id: string }) => {
    try {
      const result = (await client.getJob(job_id)) as {
        status?: string;
        error?: {
          code?: string;
          diagnosis?: { causes?: Array<{ field?: string; message?: string }> };
        };
      };
      const lines: string[] = [];
      // Table first (id labels only — the job endpoint does not return the
      // original request, so employee/shift names are not available here).
      const table = rosterFor(result);
      if (table !== null) lines.push(table, '');
      lines.push(JSON.stringify(result, null, 2));
      if (result?.status === 'running') {
        lines.push('', 'Still running. Wait ~15 seconds and call `get_solve_job` again.');
      }
      // Job that finished with no solution: if a diagnosis is present, format the
      // relaxation candidates (same guidance as the synchronous 422) so the agent
      // can ask the user which constraint to loosen.
      if (result?.status === 'failed' && result.error?.code === 'no_solution') {
        const causes = result.error.diagnosis?.causes ?? [];
        if (causes.length > 0) {
          lines.push(
            '',
            'The constraints contradict each other. Relaxing any one of these should make the schedule solvable ' +
              '(most likely first) — ask the user which one they want to change:',
          );
          for (const c of causes) {
            lines.push(`  - ${c.field ?? 'constraint'}: ${c.message ?? ''}`);
          }
        } else {
          lines.push(
            '',
            'No feasible schedule exists and no single constraint explains it, so several constraints are likely ' +
              'interacting. Ask the user which requirements are flexible, then retry with those relaxed.',
          );
        }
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
    if (err.status === 404) {
      lines.push(
        '',
        'Hint: the job_id may be wrong, or the job belongs to a different API key account.',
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
