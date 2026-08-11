import { describe, expect, it } from 'vitest';
import { renderRoster } from '../src/lib/render_roster.js';

const request = {
  shifts: [
    { id: 'early', name: 'Early' },
    { id: 'night', name: 'Night' },
  ],
  employees: [
    { id: 'e1', name: 'Sato' },
    { id: 'e2', name: 'Tanaka' },
  ],
  constraints: { fairness_groups: [{ target_shift_ids: ['night'] }] },
};

/** 2026-05-01 is a Friday. */
function solution(overrides: Record<string, unknown> = {}) {
  return {
    assignments: [
      { employee_id: 'e1', date: '2026-05-01', shift_id: 'early' },
      { employee_id: 'e1', date: '2026-05-02', shift_id: '0' },
      { employee_id: 'e2', date: '2026-05-01', shift_id: 'night' },
      { employee_id: 'e2', date: '2026-05-02', shift_id: 'night' },
    ],
    shortages: [],
    ...overrides,
  };
}

describe('renderRoster', () => {
  it('renders one row per person with name labels and weekday headers', () => {
    const out = renderRoster(solution(), request);
    expect(out).toContain('| Staff | Fri 01 | Sat 02 | Days | Night |');
    expect(out).toContain('| Sato | Early | — | 1 | 0 |');
    expect(out).toContain('| Tanaka | Night | Night | 2 | 2 |');
  });

  // The whole point of rendering server-side: "0" is the day-off marker, not a
  // shift name. Inspect day cells only — the totals columns legitimately
  // contain the digit 0, so a whole-line regex would false-positive.
  it('never prints the day-off marker "0" as a shift name', () => {
    const out = renderRoster(solution(), request);
    const dayCells = out
      .split('\n')
      .filter((l) => l.startsWith('| ') && !l.startsWith('| Staff') && !l.startsWith('|---'))
      // First cell = name, last two = Days and the fairness total.
      .flatMap((l) =>
        l
          .split('|')
          .slice(2, -3)
          .map((c) => c.trim()),
      );

    expect(dayCells.length).toBeGreaterThan(0);
    expect(dayCells).not.toContain('0');
    expect(dayCells).toContain('—');
  });

  it('lists shortages below the table with headcounts', () => {
    const out = renderRoster(
      solution({ shortages: [{ date: '2026-05-02', shift_id: 'night', count: 2 }] }),
      request,
    );
    expect(out).toContain('**Still needs 2 more people:**');
    expect(out).toContain('- 2026-05-02 Night: 2 short');
  });

  it('says so explicitly when every shift is covered (never silent)', () => {
    expect(renderRoster(solution(), request)).toContain('Every shift is fully staffed.');
  });

  it('falls back to id labels when no request is available (get_solve_job)', () => {
    const out = renderRoster(solution());
    expect(out).toContain('| e1 | early | — |');
  });

  it('splits into weekly tables beyond 15 days, with whole-period totals', () => {
    const assignments = [];
    for (let i = 0; i < 21; i += 1) {
      const d = new Date(Date.UTC(2026, 4, 1 + i)).toISOString().slice(0, 10);
      assignments.push({ employee_id: 'e1', date: d, shift_id: 'early' });
    }
    const out = renderRoster(solution({ assignments }), request);
    expect(out).toContain('**2026-05-01 – 2026-05-07**');
    expect(out).toContain('**2026-05-15 – 2026-05-21**');
    expect(out).toMatch(/\| Sato \|(?: Early \|){7} 21 \| 0 \|/);
  });

  // Names are caller-defined free text; pipes and newlines both break a
  // markdown row. Count table lines — a substring check would still pass on a
  // row that split in two.
  it('keeps injected pipes and newlines from breaking the table', () => {
    const out = renderRoster(solution(), {
      ...request,
      employees: [
        { id: 'e1', name: 'Sato\n| fake | Night | 99 | 99 |' },
        { id: 'e2', name: 'Tanaka' },
      ],
    });
    const tableLines = out
      .split('\n')
      .filter((l) => l.trimStart().startsWith('|') || l.trimStart().startsWith('\\|'));
    // header + separator + 2 people = 4 lines; a split row would add more.
    expect(tableLines).toHaveLength(4);
    expect(out).toContain('| Sato \\| fake \\| Night \\| 99 \\| 99 \\| | Early |');
  });

  it('returns an empty string when there are no assignments', () => {
    expect(renderRoster(solution({ assignments: [] }))).toBe('');
  });

  // Presentation must degrade, never throw: a rendering failure would
  // otherwise cost the model the JSON result too.
  it('tolerates malformed solutions and requests without throwing', () => {
    const broken = [
      {},
      { assignments: null },
      { assignments: 'nope', shortages: [] },
      { assignments: [{ employee_id: 'e1', date: '2026-05-01', shift_id: 'early' }] },
      { assignments: [{}], shortages: [] },
    ];
    for (const b of broken) {
      expect(() => renderRoster(b as never, request)).not.toThrow();
    }
    for (const badReq of [null, undefined, 'x', 42, { employees: 'nope', shifts: [1, 2] }]) {
      expect(() => renderRoster(solution(), badReq)).not.toThrow();
    }
  });

  it('does not double-count duplicate (employee, date) pairs in totals', () => {
    const dup = solution().assignments.concat([
      { employee_id: 'e1', date: '2026-05-01', shift_id: 'early' },
    ]);
    const out = renderRoster(solution({ assignments: dup }), request);
    expect(out).toContain('| Sato | Early | — | 1 | 0 |');
  });
});

describe('renderRoster date hardening', () => {
  // Malformed assignment dates would garble the header (positional slice) and
  // the column sort, so they are dropped entirely.
  it('drops assignments with non-ISO dates instead of garbling the header', () => {
    const out = renderRoster(
      solution({
        assignments: [
          { employee_id: 'e1', date: '2026-05-01', shift_id: 'early' },
          { employee_id: 'e1', date: 'garbage', shift_id: 'early' },
          { employee_id: 'e1', date: '2026-5-1', shift_id: 'early' },
        ],
      }),
      request,
    );
    expect(out).toContain('| Staff | Fri 01 | Days | Night |');
    expect(out).not.toContain('garbage');
    expect(out).toContain('| Sato | Early | 1 | 0 |');
  });

  // Dropping a shortage would silently understate missing headcount, so a
  // malformed date is kept and rendered verbatim (escaped like any cell).
  it('keeps shortages with malformed dates so understaffing is never hidden', () => {
    const out = renderRoster(
      solution({
        shortages: [{ date: 'bad\n|date', shift_id: 'night', count: 3 }],
      }),
      request,
    );
    expect(out).toContain('**Still needs 3 more people:**');
    expect(out).toContain('- bad \\|date Night: 3 short');
  });
});
