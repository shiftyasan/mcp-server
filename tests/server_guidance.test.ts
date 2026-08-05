import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';
import { makePlanShiftHandler, planShiftConfig } from '../src/prompts/plan_shift.js';

/**
 * Guards on the guidance we ship to agents.
 *
 * These are budget and consistency checks, not behavior tests: the failure modes
 * they catch (silently truncated instructions, a version that no longer matches the
 * published package) are invisible at runtime and only show up as an agent that
 * quietly stops following the workflow.
 */

const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { version: string };

describe('server instructions', () => {
  it('fits in the 2 KB budget hosts truncate at', () => {
    // Claude Code truncates server instructions at 2 KB. Going over does not error —
    // the tail is just dropped, so the last rules silently stop applying.
    expect(Buffer.byteLength(SERVER_INSTRUCTIONS, 'utf8')).toBeLessThanOrEqual(2048);
  });

  it('states the rules an agent gets wrong without being told', () => {
    // Each of these corresponds to a way an agent misreports a result:
    // claiming "no limit" on consecutive days, calling understaffing a failure,
    // dropping the infeasibility diagnosis, or reporting discarded preferences as honored.
    expect(SERVER_INSTRUCTIONS).toMatch(/max_consecutive_working_days/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Understaffing is not an error/);
    expect(SERVER_INSTRUCTIONS).toMatch(/diagnosis\.causes\[\]/);
    expect(SERVER_INSTRUCTIONS).toMatch(/dropped constraints/i);
    // Tool call order has to survive here as well as in the tool descriptions.
    expect(SERVER_INSTRUCTIONS.indexOf('validate_shift_input')).toBeLessThan(
      SERVER_INSTRUCTIONS.indexOf('solve_shift'),
    );
  });

  it('does not leak internal hosts or the brand misspelling', () => {
    expect(SERVER_INSTRUCTIONS).not.toMatch(/run\.app|herokuapp|shiftyasan-dev/);
    expect(SERVER_INSTRUCTIONS).not.toMatch(new RegExp(['Shift', 'Yasan'].join(' ')));
  });
});

describe('plan_shift prompt', () => {
  const render = (args: { period?: string; context?: string }) => {
    const result = makePlanShiftHandler()(args);
    return result.messages[0]!.content.text;
  };

  it('declares optional arguments only, so it can be invoked bare', () => {
    // Claude Code exposes prompts as slash commands; a required argument would make
    // `/mcp__shiftyasan__plan_shift` fail when typed without one.
    for (const schema of Object.values(planShiftConfig.argsSchema)) {
      expect(schema.isOptional()).toBe(true);
    }
  });

  it('tells the agent not to invent inputs and how to render the roster', () => {
    const text = render({});
    expect(text).toMatch(/Do not guess/);
    expect(text).toMatch(/one row per person/i);
    // The totals column is what a manager checks to judge fairness.
    expect(text).toMatch(/totals on the right/);
    expect(text).toMatch(/Never dump raw JSON/);
    expect(text).toMatch(/dropped constraints/);
  });

  it('echoes supplied arguments and suppresses re-asking for them', () => {
    const text = render({ period: '2026-09-01 to 2026-09-30', context: '18 staff, 3 shifts' });
    expect(text).toContain('2026-09-01 to 2026-09-30');
    expect(text).toContain('18 staff, 3 shifts');
    expect(text).toMatch(/Do not re-ask/);
  });

  it('omits the "known so far" block entirely when called with no arguments', () => {
    expect(render({})).not.toMatch(/Known so far/);
  });
});

describe('version', () => {
  it('matches package.json', async () => {
    // The server reports SERVER_VERSION over MCP; hosts show it in their server list.
    // It drifted to 0.1.0 while npm was on 0.1.1 before this test existed.
    const src = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
    const declared = /const SERVER_VERSION = '([^']+)'/.exec(src)?.[1];
    expect(declared).toBe(pkg.version);
  });
});
