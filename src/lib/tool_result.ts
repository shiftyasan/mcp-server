import { renderRoster, type RosterSolution } from './render_roster.js';

/**
 * Renders the roster table for a solve/job response body.
 *
 * Presentation only — a rendering problem must never cost the model the JSON
 * result, so this returns null instead of throwing. `request` is optional:
 * `get_solve_job` has no request to read labels from, and the table falls back
 * to id labels.
 */
export function rosterFor(body: unknown, request?: unknown): string | null {
  if (body === null || typeof body !== 'object') return null;
  const solution = (body as { solution?: unknown }).solution;
  if (solution === null || typeof solution !== 'object') return null;
  try {
    const table = renderRoster(solution as RosterSolution, request);
    return table === '' ? null : table;
  } catch {
    return null;
  }
}

/**
 * The `structuredContent` payload for a successful result (MCP 2025-06-18).
 *
 * Machine-readable copy of the response body; the serialized JSON stays in
 * `content` too, because the spec keeps text as the backwards-compatible
 * channel and older clients read nothing else. Plain objects only.
 */
export function asStructured(body: unknown): Record<string, unknown> | undefined {
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : undefined;
}
