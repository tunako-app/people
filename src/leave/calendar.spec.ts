import { describe, expect, it } from 'vitest';
import { countDays, easter, frenchHolidays, monthsBetween, periodStart } from './calendar';

describe('calendar', () => {
  it('computes Easter', () => {
    expect([2024, 2025, 2026, 2027, 2028].map(easter)).toEqual([
      '2024-03-31',
      '2025-04-20',
      '2026-04-05',
      '2027-03-28',
      '2028-04-16',
    ]);
  });

  it('lists the eleven French holidays, the moving ones from Easter', () => {
    const h = frenchHolidays(2026);
    expect(h).toHaveLength(11);
    expect(h.find((x) => x.name === 'Lundi de Pâques')?.date).toBe('2026-04-06');
    expect(h.find((x) => x.name === 'Ascension')?.date).toBe('2026-05-14');
    expect(h.find((x) => x.name === 'Lundi de Pentecôte')?.date).toBe('2026-05-25');
    expect(h.map((x) => x.date)).toEqual([...h.map((x) => x.date)].sort());
  });

  const base = {
    unit: 'half-day' as const,
    halfDayStart: false,
    halfDayEnd: false,
    holidays: new Set(['2026-12-25']),
  };

  it('counts working days Monday to Saturday or Monday to Friday, without holidays', () => {
    const week = { ...base, start: '2026-12-21', end: '2026-12-27' };
    expect(countDays({ ...week, counting: 'mon-sat' })).toBe(5); // 21 22 23 24 and Saturday 26, not the 25th
    expect(countDays({ ...week, counting: 'mon-fri' })).toBe(4);
  });

  it('counts half days only for a type that has them', () => {
    const r = {
      start: '2026-12-21',
      end: '2026-12-22',
      counting: 'mon-fri' as const,
      halfDayStart: true,
      halfDayEnd: true,
      holidays: new Set<string>(),
    };
    expect(countDays({ ...r, unit: 'half-day' })).toBe(1);
    expect(countDays({ ...r, unit: 'day' })).toBe(2);
  });

  it('finds the leave year and the months already over', () => {
    expect(periodStart('2026-12-11', '06-01')).toBe('2026-06-01');
    expect(periodStart('2026-03-01', '06-01')).toBe('2025-06-01');
    expect(monthsBetween('2026-06-01', '2026-12-11').map((m) => m.first)).toEqual([
      '2026-06-01',
      '2026-07-01',
      '2026-08-01',
      '2026-09-01',
      '2026-10-01',
      '2026-11-01',
    ]);
  });
});
