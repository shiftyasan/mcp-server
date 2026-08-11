import { z } from 'zod';
import type { ShiftyasanClient } from '../client/shiftyasan.js';
import { ShiftyasanApiError } from '../client/shiftyasan.js';
import { asStructured } from '../lib/tool_result.js';
import { formatDroppedConstraints } from './dropped_constraints.js';

/**
 * `validate_shift_input` MCP tool.
 *
 * The tool an AI agent calls to schema-check a SolveRequest before submitting it.
 * Calls the public API's `POST /v1/public/solve/validate` (free, not billed).
 *
 * input: any JSON object (the public API's SolveRequest shape)
 * output: { valid, schedule_days, shift_count, duty_count, employee_count },
 *         or an error detail (RFC 7807)
 *
 * The declared input schema is deliberately "any object", leaving real validation
 * to the API server. Duplicating validation client-side would add a synchronization
 * cost every time the API schema changes, and agents commonly use this tool just to
 * ask "what shape should this field be?" — so the input stays permissive while the
 * error detail stays rich.
 */

export const validateShiftInputConfig = {
  title: 'Validate Shiftyasan solver input',
  description:
    'Validate a shift solver request payload against the Shiftyasan public API schema. ' +
    'Free of charge (does not run the solver). Use this before `solve_shift` to confirm ' +
    'the request shape is correct, especially when constructing the payload programmatically. ' +
    'Returns either {valid: true, ...summary} or an RFC 7807 problem detail with field-level errors.',
  inputSchema: {
    request: z
      .record(z.unknown())
      .describe(
        'The full SolveRequest payload (schedule_period, shifts, duties, employees, constraints, options). ' +
          'Schema: GET <base URL>/v1/public/openapi.json (base URL = SHIFTYASAN_BASE_URL, default https://api.shiftyasan.com).',
      ),
  },
} as const;

export function makeValidateShiftInputHandler(client: ShiftyasanClient) {
  return async ({ request }: { request: Record<string, unknown> }) => {
    try {
      const { body, dropped } = await client.validate(request);
      const result = body as { hints?: Array<{ field?: string; hint?: string }> };
      const lines = [JSON.stringify(result, null, 2)];
      // Surface dropped inputs first, so they are not buried after "valid".
      lines.push(...formatDroppedConstraints(dropped));
      // Hints from the API listing supported constraints this request does not use,
      // giving the agent an opening to ask the user whether any of them apply.
      if (Array.isArray(result?.hints) && result.hints.length > 0) {
        lines.push(
          '',
          'This request is valid. The API also supports these currently-unused constraints — ' +
            'consider asking the user if any apply:',
        );
        for (const h of result.hints) {
          if (h?.field && h?.hint) lines.push(`  - ${h.field}: ${h.hint}`);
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
    if (err.problem?.errors && err.problem.errors.length > 0) {
      lines.push('', 'Field-level errors:');
      for (const e of err.problem.errors) {
        const path = e.path?.join('.') ?? '<root>';
        lines.push(`  - ${path}: ${e.message ?? e.code ?? 'invalid'}`);
      }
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
