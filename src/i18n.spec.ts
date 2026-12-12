import { describe, expect, it } from 'vitest';
import { day, tr } from './i18n';

describe('dates in the sentences the server writes', () => {
  it('writes a day in French words', () => {
    expect(day('fr', '2026-12-21')).toBe('21 décembre 2026');
    expect(day('fr', '2027-01-04T00:00:00.000Z')).toBe('4 janvier 2027');
  });

  it('never leaves an ISO date in a to-do title', () => {
    for (const title of [
      tr('fr', 'approveLeave')('Karim', '2026-12-21', '2026-12-24'),
      tr('fr', 'probation')('Karim', '2026-12-21'),
      tr('fr', 'guestEnds')('Karim', '2026-12-21'),
      tr('fr', 'leaveBetween')('2026-12-21', '2026-12-24'),
    ])
      expect(title).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});
