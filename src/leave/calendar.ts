import { addDays, eachDay, weekday } from '../util';

/** Easter Sunday of a year (the anonymous Gregorian algorithm). */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The eleven national public holidays of metropolitan France, the moving ones computed from Easter. */
export function frenchHolidays(year: number): Array<{ date: string; name: string }> {
  const easterDay = easter(year);
  return [
    { date: `${year}-01-01`, name: "Jour de l'an" },
    { date: addDays(easterDay, 1), name: 'Lundi de Pâques' },
    { date: `${year}-05-01`, name: 'Fête du Travail' },
    { date: `${year}-05-08`, name: 'Victoire 1945' },
    { date: addDays(easterDay, 39), name: 'Ascension' },
    { date: addDays(easterDay, 50), name: 'Lundi de Pentecôte' },
    { date: `${year}-07-14`, name: 'Fête nationale' },
    { date: `${year}-08-15`, name: 'Assomption' },
    { date: `${year}-11-01`, name: 'Toussaint' },
    { date: `${year}-11-11`, name: 'Armistice 1918' },
    { date: `${year}-12-25`, name: 'Noël' },
  ].sort((x, y) => x.date.localeCompare(y.date));
}

export interface CountInput {
  start: string;
  end: string;
  counting: 'mon-fri' | 'mon-sat';
  unit: 'day' | 'half-day';
  halfDayStart: boolean;
  halfDayEnd: boolean;
  holidays: Set<string>;
}

/**
 * The days a leave counts: Sundays and public holidays never, Saturdays only for `mon-sat` (jours ouvrables).
 * A half day (afternoon start, noon end) counts 0.5, but only for a type that allows half days.
 */
export function countDays(i: CountInput): number {
  let total = 0;
  for (const day of eachDay(i.start, i.end)) {
    const wd = weekday(day);
    if (wd === 0 || (wd === 6 && i.counting === 'mon-fri') || i.holidays.has(day)) continue;
    let value = 1;
    if (i.unit === 'half-day') {
      if (day === i.start && i.halfDayStart) value -= 0.5;
      if (day === i.end && i.halfDayEnd) value -= 0.5;
    }
    total += value;
  }
  return total;
}

/** The first day of the leave year that holds `day`, for a year starting on `MM-DD`. */
export function periodStart(day: string, startsOn: string): string {
  const year = Number(day.slice(0, 4));
  const candidate = `${year}-${startsOn}`;
  return candidate <= day ? candidate : `${year - 1}-${startsOn}`;
}

/** The first `MM-DD` on or after `from`. */
export function nextOccurrence(from: string, monthDay: string): string {
  const year = Number(from.slice(0, 4));
  const candidate = `${year}-${monthDay}`;
  return candidate >= from ? candidate : `${year + 1}-${monthDay}`;
}

export function monthsBetween(
  fromPeriodStart: string,
  today: string,
): Array<{ first: string; last: string }> {
  const out: Array<{ first: string; last: string }> = [];
  let [y, m] = [Number(fromPeriodStart.slice(0, 4)), Number(fromPeriodStart.slice(5, 7))];
  for (let n = 0; n < 24; n++) {
    const first = `${y}-${String(m).padStart(2, '0')}-01`;
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const last = addDays(next, -1);
    if (last >= today) break;
    out.push({ first, last });
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
  }
  return out;
}
