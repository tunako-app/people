/** Splits CSV text into rows of cells: quotes, doubled quotes, CRLF, a `;` or `,` separator (French Excel writes `;`). */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

/** One quoted cell for writing. */
export const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const csvLine = (cells: unknown[]): string => cells.map(csvCell).join(',');

export const CSV_HEADER = [
  'name',
  'email',
  'phone',
  'jobTitle',
  'type',
  'teams',
  'managerEmail',
  'site',
  'startDate',
  'endDate',
];
export const CSV_EXAMPLE = [
  'Ada Martin',
  'ada.martin@example.com',
  '+33 4 72 00 00 00',
  'Accountant',
  'employee',
  'Accounting|Management',
  'boss@example.com',
  'Lyon',
  '2027-01-04',
  '',
];

const KEYS: Record<string, string> = {
  name: 'name',
  email: 'email',
  phone: 'phone',
  jobtitle: 'jobTitle',
  type: 'type',
  teams: 'teamNames',
  manageremail: 'managerEmail',
  site: 'siteName',
  startdate: 'startDate',
  enddate: 'endDate',
  sourceid: 'sourceId',
};

/** The records of a CSV file with the template's header (any case; `teams` is a `|` list). */
export function csvToRecords(text: string): Array<Record<string, unknown>> {
  const [header, ...lines] = parseCsvRows(text);
  if (!header) throw new Error('the file is empty');
  const columns = header.map((h) => KEYS[h.trim().toLowerCase()]);
  if (!columns.includes('name')) throw new Error('the header has no name column');
  return lines.map((cells) => {
    const rec: Record<string, unknown> = {};
    columns.forEach((key, i) => {
      const v = (cells[i] ?? '').trim();
      if (!key || v === '') return;
      rec[key] =
        key === 'teamNames'
          ? v
              .split('|')
              .map((t) => t.trim())
              .filter(Boolean)
          : v;
    });
    return rec;
  });
}
