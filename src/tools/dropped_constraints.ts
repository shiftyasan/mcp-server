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

/** Inputs that may be dropped, with the reason and a workaround. Matched on the path suffix. */
const REASONS: Array<{ match: (path: string) => boolean; reason: string }> = [
  {
    match: (p) => p.endsWith('preferences.avoided_shift'),
    reason:
      'the solver has no "avoid this shift" preference yet. Workaround: remove that shift from the ' +
      "employee's assignable_shift_ids (hard), or express it as a preferred_shift on the shift they should get instead",
  },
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
 * Renders a path for display, decoding the percent-escaped employee id the API
 * puts in it. Ids are caller-defined free text, so the API escapes them to keep
 * them from colliding with the header's comma separator; without decoding, a
 * Japanese id reads as `employees.%E7%94%B0%E4%B8%AD...` here.
 *
 * Decoding is skipped when the result carries a control character: these lines
 * are a bulleted block the agent reads, so a decoded newline could forge extra
 * entries in it. The raw path is already safe to print in that case.
 * Matching still runs on the raw path — see formatDroppedConstraints.
 */
function displayPath(path: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return path; // a stray "%" is not a valid escape; show what we received
  }
  return /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(decoded) ? path : decoded;
}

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
    // Match on the raw path: REASONS keys off the structural prefix/suffix,
    // which percent-encoding leaves untouched.
    const hit = REASONS.find((r) => r.match(path));
    lines.push(`  - ${displayPath(path)}${hit ? ` — ${hit.reason}` : ''}`);
  }
  return lines;
}
