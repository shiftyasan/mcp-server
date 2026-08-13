/**
 * Builds the warning text for constraints the server accepted but could not
 * pass through to the solver.
 *
 * The public schema is more expressive than the solver, so some inputs are
 * dropped during translation. The API reports this via the
 * `X-Shiftyasan-Dropped-Constraints` header; this turns it into a sentence the
 * agent can relay to the user. Staying silent would let the agent claim those
 * preferences were honored when they were not.
 */

/**
 * Inputs that may be dropped, with the reason and a workaround. Each entry carries its own
 * matcher — some key off the end of the path, others off the start — because the API builds
 * these paths differently depending on where the input sits in the request.
 *
 * `preferences[].type: "avoided_shift"` used to be listed here. The solver applies it now
 * (as a soft penalty on that shift for that date), so the API no longer reports it as
 * dropped. An older API deployment that still does falls through to the unexplained-path
 * branch below, which names the path without inventing a reason for it.
 */
const REASONS: Array<{ match: (path: string) => boolean; reason: string }> = [
  {
    match: (p) => p.endsWith('working_days_per_week.max'),
    reason:
      'the solver takes a single weekly target, so only `min` is used. Workaround: use ' +
      'working_days_per_month for an upper bound over the whole period',
  },
  {
    match: (p) => p.startsWith('constraints.employee_pairings.require'),
    reason:
      'the solver only supports keeping employees apart, not forcing them together. Workaround: ' +
      'use fixed_assignments to place them on the same shift explicitly',
  },
];

/**
 * Returns the warning lines (empty array when nothing was dropped).
 * Callers append these after the result JSON.
 */
export function formatDroppedConstraints(dropped: string[]): string[] {
  if (dropped.length === 0) return [];
  const lines = [
    '',
    'WARNING — the following parts of the request were accepted but NOT applied by the solver. ' +
      'Do not tell the user these were honored:',
  ];
  for (const path of dropped) {
    const hit = REASONS.find((r) => r.match(path));
    lines.push(`  - ${path}${hit ? ` — ${hit.reason}` : ''}`);
  }
  return lines;
}
