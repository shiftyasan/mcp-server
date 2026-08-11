/**
 * Server instructions returned in the MCP `initialize` response.
 *
 * The spec describes this as a hint clients MAY add to the model's system prompt.
 * Claude Code injects it at session start; with tool search enabled, this text and
 * the tool names are often the ONLY thing loaded up front — so it has to answer
 * "when should I reach for this server, and in what order do I call it?".
 *
 * Rules for editing this string:
 *
 * - **Keep it under 2 KB.** Claude Code truncates server instructions at 2 KB.
 *   `instructions.test.ts` fails the build if this grows past that.
 * - **Do not restate tool descriptions.** This is for cross-tool workflow and
 *   facts that no single tool description owns.
 * - **Do not put anything load-bearing here that is not also enforced elsewhere.**
 *   Claude Desktop currently receives instructions but does not read them, so a
 *   correctness rule that lives only here silently does not apply there. Ordering
 *   requirements are duplicated in the tool descriptions for that reason.
 * - No marketing copy, no security controls (the API enforces those server-side).
 */
export const SERVER_INSTRUCTIONS = `Shiftyasan builds staff work schedules (rosters) with a constraint-optimization engine. Reach for it when the user wants to create, fix up, or rebalance a shift schedule for a team.

Workflow:
1. Gather the real numbers from the user: date range, shift types, who can work which shift, and how many people are needed per shift per day. Never invent staff, shift times, or headcounts — ask.
2. Call validate_shift_input. It is free, needs no API key, and reports field-level errors plus "hints" listing supported constraints the request is not using yet. Offer relevant hints to the user before solving.
3. Call solve_shift. If it returns 202 with a job_id, poll get_solve_job about every 15 seconds until status is "completed" or "failed" (usually 2-7 minutes).

Facts that change how you should read results:
- Solve results start with a pre-rendered markdown roster table (one row per person, one column per day, "—" = day off). Show it to the user as-is; derive your own layout only if they ask for a different view.
- Omitting constraints.max_consecutive_working_days does NOT mean unlimited. The engine still applies a hard cap of 6 consecutive days and prefers 5. Set it explicitly to change that.
- Understaffing is not an error. When nobody can cover a slot the response still contains a schedule, with shortage markers for the uncovered slots. Report those as "these slots need more people", not as a failure.
- On 422 with no feasible solution, the body carries diagnosis.causes[] naming the constraints whose removal makes the problem solvable. Present those as choices to the user instead of just reporting failure.
- If a response reports dropped constraints, tell the user which of their requests were NOT applied. Never summarize a schedule as honoring a preference the API said it discarded.
- Schedules are capped at 31 days. Split longer periods into separate requests.

Every staffing_demand array must have exactly one entry per day in the schedule period.`;
