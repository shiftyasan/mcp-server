/**
 * Renders a solved roster as a markdown table for the MCP client to show.
 *
 * Without this, every client re-derives the presentation from the flat
 * `assignments[]` array and gets a different answer each time — including
 * printing the literal `"0"`, which is the day-off marker, as though it were
 * a shift name. Rendering server-side keeps the layout identical on every
 * call and in every client. The hosted MCP endpoint renders the same table.
 *
 * The shape follows what a schedule manager reads first: one row per person,
 * one column per day, totals on the right, shortages below.
 */

/** Day-off marker in `assignments[].shift_id`. Not a shift the caller defined. */
const OFF = '0';
/**
 * Dates must be ISO `YYYY-MM-DD`: `dayHeader` slices the day out by position
 * and the columns sort lexicographically, so a malformed date would garble the
 * header row and the column order. Assignments failing this are dropped.
 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Beyond this many days a single table stops fitting on a phone, so split by week. */
const MAX_DAYS_PER_TABLE = 15;
const DAYS_PER_WEEK = 7;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

interface Assignment {
  employee_id: string;
  date: string;
  shift_id: string;
}

interface Shortage {
  date: string;
  shift_id: string;
  count: number;
}

/** The parts of a solve response's `solution` object the renderer reads. */
export interface RosterSolution {
  assignments?: unknown;
  shortages?: unknown;
}

/**
 * Label sources read from the solve request.
 *
 * Deliberately structural: `get_solve_job` never sees the request (the job
 * endpoint does not return it), so the renderer has to work from ids alone
 * and simply label rows with them. A table labelled by id still beats raw JSON.
 */
interface RosterLabels {
  employeeNames: Map<string, string>;
  shiftNames: Map<string, string>;
  /** Shifts being shared fairly (nights, typically). Each gets its own total column. */
  fairShiftIds: string[];
}

export function renderRoster(solution: RosterSolution, request?: unknown): string {
  // Trust nothing about the shape. This is presentation code: if it cannot
  // render, it must degrade to an empty string — never throw, because the
  // JSON result still has to reach the model.
  //
  // Row contents are validated too, not just the arrays: a single assignment
  // without a `date` would otherwise break the header generation and lose the
  // whole table.
  const assignments = (Array.isArray(solution?.assignments) ? solution.assignments : []).filter(
    (a): a is Assignment =>
      a !== null &&
      typeof a === 'object' &&
      typeof (a as { employee_id?: unknown }).employee_id === 'string' &&
      typeof (a as { date?: unknown }).date === 'string' &&
      ISO_DATE.test((a as { date: string }).date) &&
      typeof (a as { shift_id?: unknown }).shift_id === 'string',
  );
  const shortages = (Array.isArray(solution?.shortages) ? solution.shortages : []).filter(
    (s): s is Shortage =>
      s !== null &&
      typeof s === 'object' &&
      typeof (s as { date?: unknown }).date === 'string' &&
      typeof (s as { shift_id?: unknown }).shift_id === 'string' &&
      typeof (s as { count?: unknown }).count === 'number',
  );
  const labels = readLabels(request);
  const dates = [...new Set(assignments.map((a) => a.date))].sort();
  if (dates.length === 0) return '';

  // Insertion order = the order the solver reported people in, which keeps a
  // re-solve of the same roster visually comparable to the previous one.
  const employeeIds: string[] = [];
  const byEmployee = new Map<string, Map<string, string>>();
  // Totals cover the whole period, so they are counted once here and shared by
  // every weekly chunk — a per-week total would change meaning halfway down a
  // split table.
  const totals = new Map<string, { worked: number; fair: Map<string, number> }>();

  for (const a of assignments) {
    let row = byEmployee.get(a.employee_id);
    if (!row) {
      row = new Map<string, string>();
      byEmployee.set(a.employee_id, row);
      employeeIds.push(a.employee_id);
      totals.set(a.employee_id, {
        worked: 0,
        fair: new Map(labels.fairShiftIds.map((id) => [id, 0])),
      });
    }
    // Duplicate (employee, date) pairs keep the first value; counting both
    // would desynchronize the visible cell from the totals column.
    if (row.has(a.date)) continue;
    row.set(a.date, a.shift_id);

    if (a.shift_id === OFF) continue;
    const t = totals.get(a.employee_id)!;
    t.worked += 1;
    const fair = t.fair.get(a.shift_id);
    if (fair !== undefined) t.fair.set(a.shift_id, fair + 1);
  }

  const chunks = dates.length > MAX_DAYS_PER_TABLE ? chunk(dates, DAYS_PER_WEEK) : [dates];

  const out: string[] = [];
  for (const week of chunks) {
    if (chunks.length > 1) out.push(`**${week[0]} – ${week[week.length - 1]}**`, '');
    out.push(...table(week, employeeIds, byEmployee, labels, totals));
    out.push('');
  }

  out.push(...shortageLines(shortages, labels));
  return out.join('\n').trimEnd();
}

function table(
  week: string[],
  employeeIds: string[],
  byEmployee: Map<string, Map<string, string>>,
  labels: RosterLabels,
  totals: Map<string, { worked: number; fair: Map<string, number> }>,
): string[] {
  const header = [
    'Staff',
    ...week.map(dayHeader),
    'Days',
    ...labels.fairShiftIds.map((id) => shiftLabel(id, labels)),
  ];
  const rows = employeeIds.map((id) => {
    const row = byEmployee.get(id) ?? new Map<string, string>();
    const cells = week.map((d) => {
      const shift = row.get(d);
      return shift === undefined || shift === OFF ? '—' : shiftLabel(shift, labels);
    });
    const t = totals.get(id);
    const fairCounts = labels.fairShiftIds.map((fid) => t?.fair.get(fid) ?? 0);
    return [employeeLabel(id, labels), ...cells, String(t?.worked ?? 0), ...fairCounts.map(String)];
  });

  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ];
}

function shortageLines(shortages: Shortage[], labels: RosterLabels): string[] {
  // Always say something: silence here reads as "fully staffed", and a manager
  // acting on that does not send anyone to cover the gap.
  if (shortages.length === 0) return ['Every shift is fully staffed.'];

  const total = shortages.reduce((n, s) => n + s.count, 0);
  // Unlike assignments, shortages with a malformed date are NOT dropped: a
  // dropped row silently understates how many people are missing. The bullet
  // list renders the date verbatim (no slicing), so a weird date cannot garble
  // anything — it just needs the same cell escaping as names.
  return [
    `**Still needs ${total} more ${total === 1 ? 'person' : 'people'}:**`,
    ...shortages.map(
      (s) => `- ${cellText(s.date)} ${shiftLabel(s.shift_id, labels)}: ${s.count} short`,
    ),
  ];
}

function dayHeader(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = Number.isNaN(d.getTime()) ? '' : `${WEEKDAYS[d.getUTCDay()]} `;
  return `${day}${date.slice(8)}`;
}

function employeeLabel(id: string, labels: RosterLabels): string {
  return cellText(labels.employeeNames.get(id) ?? id);
}

function shiftLabel(id: string, labels: RosterLabels): string {
  return cellText(labels.shiftNames.get(id) ?? id);
}

/**
 * Makes a caller-defined name safe to drop into one markdown cell.
 *
 * Names are free text, and a markdown row is a single line, so two things
 * have to go: `|` would split the row into extra cells, and newlines would
 * split the row across lines and break the table outright.
 *
 * Control characters collapse to a space rather than nothing, so that a name
 * containing a line break reads as two words instead of silently fusing.
 */
function cellText(s: string): string {
  return s
    .replace(/[\r\n\t\v\f\u0085\u2028\u2029]+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/**
 * Best-effort read of display names out of the solve request.
 *
 * Never throws: the request reaches the tool as an unvalidated record, and a
 * malformed one must degrade to id labels rather than lose the whole table.
 */
function readLabels(request: unknown): RosterLabels {
  const employeeNames = new Map<string, string>();
  const shiftNames = new Map<string, string>();
  const fairShiftIds: string[] = [];
  if (request === null || typeof request !== 'object') {
    return { employeeNames, shiftNames, fairShiftIds };
  }
  const req = request as Record<string, unknown>;

  for (const e of asArray(req['employees'])) {
    const id = str(e['id']);
    const name = str(e['name']);
    if (id && name) employeeNames.set(id, name);
  }
  for (const s of asArray(req['shifts'])) {
    const id = str(s['id']);
    const name = str(s['name']);
    if (id && name) shiftNames.set(id, name);
  }
  const constraints = req['constraints'];
  if (constraints !== null && typeof constraints === 'object') {
    for (const g of asArray((constraints as Record<string, unknown>)['fairness_groups'])) {
      // target_shift_ids holds plain strings, so asArray (object filter) is wrong here.
      const ids = g['target_shift_ids'];
      if (Array.isArray(ids)) {
        for (const id of ids) {
          const s = str(id);
          if (s && !fairShiftIds.includes(s)) fairShiftIds.push(s);
        }
      }
    }
  }
  return { employeeNames, shiftNames, fairShiftIds };
}

function asArray(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object')
    : [];
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}
