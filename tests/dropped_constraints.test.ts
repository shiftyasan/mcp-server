import { describe, expect, it } from 'vitest';
import { formatDroppedConstraints } from '../src/tools/dropped_constraints.js';

/**
 * The API percent-escapes the caller-defined employee id inside a dropped path
 * so it survives the comma-separated X-Shiftyasan-Dropped-Constraints header.
 * These tests pin that the warning block decodes it back for the agent without
 * letting a decoded id forge lines in the block.
 */
describe('formatDroppedConstraints', () => {
  const body = (dropped: string[]) => formatDroppedConstraints(dropped).slice(2);

  it('returns nothing when no constraint was dropped', () => {
    expect(formatDroppedConstraints([])).toEqual([]);
  });

  it('decodes a percent-escaped id back to what the caller sent', () => {
    const [line] = body([
      'employees.%E7%94%B0%E4%B8%AD%E5%A4%AA%E9%83%8E.working_days_per_week.max',
    ]);
    expect(line).toContain('employees.田中太郎.working_days_per_week.max');
    expect(line).not.toContain('%E7%94%B0');
  });

  it('decodes an id containing the header separator', () => {
    expect(body(['employees.emp%2C1.working_days_per_week.max'])[0]).toContain(
      'employees.emp,1.working_days_per_week.max',
    );
  });

  it('still attaches the reason and workaround after decoding', () => {
    const [line] = body(['employees.%E7%94%B0%E4%B8%AD.working_days_per_week.max']);
    // REASONS matches on the raw path's suffix, which encoding leaves untouched.
    expect(line).toContain('only `min` is used');
    expect(line).toContain('working_days_per_month');
  });

  it('explains the index-form pairing path', () => {
    const [line] = body(['constraints.employee_pairings.require[0]']);
    expect(line).toContain('constraints.employee_pairings.require[0]');
    expect(line).toContain('not forcing them together');
  });

  it('names an unrecognized path without inventing a reason for it', () => {
    const [line] = body(['employees.emp_1.something.new']);
    expect(line).toBe('  - employees.emp_1.something.new');
  });

  it('keeps a decoded newline from forging extra entries in the block', () => {
    // %0A would decode to a newline; the block is one line per dropped path, so
    // decoding here would let a caller-chosen id fabricate warning lines.
    const lines = body(['employees.emp%0A%20%20-%20fake.working_days_per_week.max']);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('%0A');
    expect(lines[0]).not.toContain('\n');
  });

  it('shows the path as received when the escape is malformed', () => {
    // A lone "%" makes decodeURIComponent throw; the line must still render.
    const [line] = body(['employees.100%.working_days_per_week.max']);
    expect(line).toContain('employees.100%.working_days_per_week.max');
  });
});
