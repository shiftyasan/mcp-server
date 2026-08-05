import { z } from 'zod';

/**
 * `plan_shift` MCP prompt.
 *
 * A user-invoked walkthrough for building a schedule end to end. MCP defines
 * prompts as user-controlled: nothing here reaches the model until someone picks
 * it, so this can be longer and more opinionated than the server instructions.
 * Claude Code surfaces it as `/mcp__shiftyasan__plan_shift`.
 *
 * Why this exists separately from the tool descriptions: the tools explain how to
 * call the API, but say nothing about how to *interview* the user for the inputs
 * or how to *present* the resulting roster. Both are where agent-built schedules
 * actually fall down — an agent that invents headcounts, or that dumps raw JSON
 * assignments, produces something a shift manager cannot check.
 *
 * The presentation rules below come from how managers read a real roster: they
 * scan one row per person, then check the per-person totals on the right to see
 * whether the load is shared fairly.
 */

export const planShiftConfig = {
  title: 'Plan a shift schedule',
  description:
    'Walk through building a staff schedule with Shiftyasan: gather the requirements, ' +
    'validate them, solve, and present the roster in a form a shift manager can check.',
  argsSchema: {
    period: z
      .string()
      .optional()
      .describe(
        'Schedule period, if known. Example: "September 2026" or "2026-09-01 to 2026-09-30".',
      ),
    context: z
      .string()
      .optional()
      .describe(
        'Anything already known about the team: number of staff, shift types, rules to honor. Free text.',
      ),
  },
} as const;

export function makePlanShiftHandler() {
  return ({ period, context }: { period?: string; context?: string }) => {
    const known = [
      period ? `Schedule period: ${period}` : null,
      context ? `What the user already told us: ${context}` : null,
    ].filter(Boolean);

    const preamble =
      known.length > 0
        ? `Known so far:\n${known.map((k) => `- ${k}`).join('\n')}\n\nDo not re-ask for what is already listed above.\n\n`
        : '';

    return {
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `${preamble}Help me build a staff shift schedule using the Shiftyasan tools. Follow this process.

## 1. Collect the inputs

Ask for whatever is still missing. Do not guess any of it — a schedule built on invented headcounts looks plausible and is useless.

- Schedule period (start and end date; 31 days maximum per request)
- Shift types, with start and end times (e.g. early 09:00-17:00, late 13:00-21:00, night 22:00-07:00)
- Staff: names or IDs, and which shifts each person can work
- How many people each shift needs, per day. Ask whether weekends or specific dates differ
- Days off people have requested, and any assignments already fixed
- Rules to honor: maximum consecutive days, rest after a night shift, monthly working days, which shifts should be shared fairly

If the user has an existing roster, ask them to paste it — it is usually faster than answering all of the above.

## 2. Validate before solving

Call \`validate_shift_input\`. It is free and needs no API key.

Read the \`hints\` in the response: they list supported constraints this request is not using. Ask the user whether any apply before spending a solve. Fix any field errors and validate again.

## 3. Solve

Call \`solve_shift\`. If it returns 202 with a \`job_id\`, poll \`get_solve_job\` about every 15 seconds until it completes (usually 2-7 minutes). Tell the user it is running rather than going silent.

If it comes back with no feasible solution, do not stop at "it failed". The response's \`diagnosis.causes[]\` names the constraints whose removal would make it solvable — present those to the user as options and ask which they would relax.

## 4. Present the roster

Never dump raw JSON assignments at the user. Render a table, one row per person and one column per day:

| Staff | Mon 1 | Tue 2 | Wed 3 | ... | Days | Nights |
|---|---|---|---|---|---|---|
| Sato | Early | Late | — | ... | 21 | 4 |
| Tanaka | Night | — | Early | ... | 20 | 5 |

Rules for the table:

- One row per person, one column per day, with the weekday in the header. Days off are \`—\`
- **Always include the per-person totals on the right** (working days, and the count of any shift being shared fairly, such as nights). This is the column a manager checks first to judge whether the load is even
- If the period is longer than about 15 days, split the table by week. A 31-column table is unreadable on a phone
- Put shortage markers in their own row at the bottom, not inline in a person's row, and label them as "slots that still need people" — they are not an error
- Translate soft-constraint violations into plain language: "Tanaka has one more night shift than an even split would give" rather than \`fairness_excess(employee tanaka)\`

## 5. Close the loop

Finish by stating explicitly:

- Which of the user's requests were honored
- Which were **not**, and why. If the response reported dropped constraints, say so plainly — never describe a schedule as respecting a preference the API told you it discarded
- What to change if they want a different balance`,
          },
        },
      ],
    };
  };
}
