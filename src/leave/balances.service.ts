import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Clock } from '../clock';
import type { EmployeeRow } from '../employees/model';
import { addDays, eachDay, newId, type Queryable, round1 } from '../util';
import { monthsBetween, nextOccurrence, periodStart } from './calendar';

export interface AccrualRule {
  siteId: string | null;
  frequency: 'monthly' | 'yearly' | 'per-event' | 'none';
  amount: number;
  cap?: number | null;
  carryOverMax?: number | null;
  carryOverExpiresOn?: string | null;
  periodStartsOn?: string;
}

export interface LeaveTypeRow {
  id: string;
  code: string | null;
  name: string;
  unit: 'day' | 'half-day';
  counting: 'mon-fri' | 'mon-sat';
  requires_proof: boolean;
  keeps_balance: boolean;
  rule_set: 'fr' | 'generic';
  accrual_rules: AccrualRule[];
}

type Q = Queryable;

interface MovementRow {
  id: string;
  at: Date;
  leave_type_id: string;
  days: string;
  reason: string;
  leave_request_id: string | null;
  note: string | null;
  by_user: string | null;
}

/** The rule that applies to a site: its own, else the one for every site, else none. */
export function ruleFor(type: LeaveTypeRow, siteId: string | null): AccrualRule | null {
  const rules = type.accrual_rules ?? [];
  return rules.find((r) => r.siteId && r.siteId === siteId) ?? rules.find((r) => !r.siteId) ?? null;
}

const startsOn = (r: AccrualRule | null) => r?.periodStartsOn ?? '01-01';

/**
 * The ledger. A balance is the sum of the movements of one leave year; the accruals of the months already
 * over are written when somebody looks (and by the daily job), each under its own key so doing it twice
 * changes nothing. Leave years are assumed to start on the first of a month.
 */
@Injectable()
export class BalancesService {
  constructor(
    readonly _db: Db,
    private readonly clock: Clock,
  ) {}

  private async movement(
    q: Q,
    m: {
      employeeId: string;
      typeId: string;
      period: string;
      days: number;
      reason: string;
      key?: string | null;
      requestId?: string | null;
      note?: string | null;
      by?: string | null;
    },
  ): Promise<boolean> {
    const { rowCount } = await q.query(
      `INSERT INTO balance_movements (id, employee_id, leave_type_id, period_start, days, reason, leave_request_id, note, by_user, key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (employee_id, leave_type_id, key) DO NOTHING`,
      [
        newId(),
        m.employeeId,
        m.typeId,
        m.period,
        m.days,
        m.reason,
        m.requestId ?? null,
        m.note ?? null,
        m.by ?? null,
        m.key ?? null,
      ],
    );
    return (rowCount ?? 0) > 0;
  }

  private async sum(q: Q, e: string, t: string, period: string, where = ''): Promise<number> {
    const { rows } = await q.query<{ s: string | null }>(
      `SELECT sum(days) AS s FROM balance_movements WHERE employee_id = $1 AND leave_type_id = $2 AND period_start = $3 ${where}`,
      [e, t, period],
    );
    return Number(rows[0].s ?? 0);
  }

  /** Carry-over, then the accruals of the months already over in the current leave year. */
  async accrue(q: Q, e: EmployeeRow, type: LeaveTypeRow, today = this.clock.today()): Promise<void> {
    if (!type.keeps_balance || e.status === 'draft') return;
    const rule = ruleFor(type, e.site_id);
    if (!rule) return;
    const period = periodStart(today, startsOn(rule));
    await this.rollOver(q, e.id, type.id, rule, period);
    if (rule.frequency === 'monthly') await this.accrueMonths(q, e, type, rule, period, today);
    if (rule.frequency === 'yearly' && today >= e.start_date && (!e.end_date || e.end_date >= period)) {
      await this.grant(q, e.id, type.id, rule, period, rule.amount, `accrual:${period}`);
    }
    await this.expireCarry(q, e.id, type.id, rule, period, today);
  }

  /** The cap says the year's accruals and carried days never exceed it. */
  private async grant(
    q: Q,
    e: string,
    t: string,
    rule: AccrualRule,
    period: string,
    amount: number,
    key: string,
  ) {
    const gained = await this.sum(q, e, t, period, "AND days > 0 AND reason IN ('accrual', 'carry-over')");
    const room = rule.cap == null ? amount : Math.max(0, Math.min(amount, rule.cap - gained));
    if (room > 0)
      await this.movement(q, { employeeId: e, typeId: t, period, days: room, reason: 'accrual', key });
  }

  private async accrueMonths(
    q: Q,
    e: EmployeeRow,
    type: LeaveTypeRow,
    rule: AccrualRule,
    period: string,
    today: string,
  ) {
    for (const { first, last } of monthsBetween(period, today)) {
      if (e.start_date > last || (e.end_date && e.end_date < first)) continue;
      const key = `accrual:${first.slice(0, 7)}`;
      const dim = eachDay(first, last).length;
      const employed = e.start_date <= first ? dim : eachDay(e.start_date, last).length;
      // A month worked in full gives the whole amount, a month started midway the share, to the half day.
      const amount =
        e.start_date <= first ? rule.amount : Math.round(((rule.amount * employed) / dim) * 2) / 2;
      const { rowCount } = await q.query(
        'SELECT 1 FROM balance_movements WHERE employee_id = $1 AND leave_type_id = $2 AND key = $3',
        [e.id, type.id, key],
      );
      if (!rowCount) await this.grant(q, e.id, type.id, rule, period, amount, key);
    }
  }

  /** At the start of a leave year what is left of the last one passes on, up to `carryOverMax`, and the rest is lost. */
  private async rollOver(q: Q, e: string, t: string, rule: AccrualRule, period: string) {
    const previous = periodStart(addDays(period, -1), startsOn(rule));
    const { rowCount } = await q.query(
      'SELECT 1 FROM balance_movements WHERE employee_id = $1 AND leave_type_id = $2 AND key = $3',
      [e, t, `rollover:${period}:in`],
    );
    if (rowCount) return;
    const remaining = await this.sum(q, e, t, previous);
    if (remaining <= 0) return;
    const carried = rule.carryOverMax == null ? remaining : Math.min(remaining, rule.carryOverMax);
    const lost = remaining - carried;
    if (lost > 0)
      await this.movement(q, {
        employeeId: e,
        typeId: t,
        period: previous,
        days: -lost,
        reason: 'expiry',
        key: `rollover:${period}:lost`,
      });
    if (carried > 0) {
      await this.movement(q, {
        employeeId: e,
        typeId: t,
        period: previous,
        days: -carried,
        reason: 'carry-over',
        key: `rollover:${period}:out`,
      });
      await this.movement(q, {
        employeeId: e,
        typeId: t,
        period,
        days: carried,
        reason: 'carry-over',
        key: `rollover:${period}:in`,
      });
    }
  }

  /** After `carryOverExpiresOn` the carried days not used are lost. */
  private async expireCarry(q: Q, e: string, t: string, rule: AccrualRule, period: string, today: string) {
    if (!rule.carryOverExpiresOn) return;
    const deadline = nextOccurrence(period, rule.carryOverExpiresOn);
    if (today <= deadline) return;
    const carried = await this.sum(q, e, t, period, "AND reason = 'carry-over'");
    if (carried <= 0) return;
    const fresh = await this.sum(q, e, t, period, "AND reason = 'accrual'");
    const total = await this.sum(q, e, t, period);
    const lost = Math.min(carried, Math.max(0, total - fresh));
    if (lost > 0)
      await this.movement(q, {
        employeeId: e,
        typeId: t,
        period,
        days: -lost,
        reason: 'expiry',
        key: `expire:${period}`,
      });
  }

  /** One balance of a person for the current leave year. */
  async balance(q: Q, e: EmployeeRow, type: LeaveTypeRow, today = this.clock.today()) {
    const rule = ruleFor(type, e.site_id);
    await this.accrue(q, e, type, today);
    const period = periodStart(today, startsOn(rule));
    const ledger = await this.sum(q, e.id, type.id, period);
    const taken = -(await this.sum(q, e.id, type.id, period, "AND reason IN ('taken', 'cancelled')"));
    const { rows } = await q.query<{ s: string | null }>(
      "SELECT sum(days) AS s FROM leave_requests WHERE employee_id = $1 AND leave_type_id = $2 AND status IN ('pending', 'correction_pending')",
      [e.id, type.id],
    );
    const pending = Number(rows[0].s ?? 0);
    const carried = await this.sum(q, e.id, type.id, period, "AND reason = 'carry-over'");
    const expired = (await this.sum(q, e.id, type.id, period, "AND reason = 'expiry'")) < 0;
    return {
      leaveTypeId: type.id,
      accrued: round1(ledger + taken),
      taken: round1(taken),
      pending: round1(pending),
      balance: round1(ledger - pending),
      expiresOn:
        rule?.carryOverExpiresOn && carried > 0 && !expired
          ? nextOccurrence(period, rule.carryOverExpiresOn)
          : null,
    };
  }

  /** Where a leave is booked: the leave year of its first day, or of today when it starts in a later year. */
  bookingPeriod(
    type: LeaveTypeRow,
    siteId: string | null,
    startDate: string,
    today = this.clock.today(),
  ): string {
    return periodStart(startDate < today ? startDate : today, startsOn(ruleFor(type, siteId)));
  }

  take(
    q: Q,
    e: EmployeeRow,
    type: LeaveTypeRow,
    requestId: string,
    days: number,
    startDate: string,
    note: string | null = null,
  ) {
    return this.movement(q, {
      employeeId: e.id,
      typeId: type.id,
      period: this.bookingPeriod(type, e.site_id, startDate),
      days: -days,
      reason: 'taken',
      requestId,
      note,
      key: `taken:${requestId}:${days}`,
    });
  }

  /** Gives back whatever a request still holds (what was taken minus what was given back before). */
  async refund(q: Q, e: EmployeeRow, type: LeaveTypeRow, requestId: string): Promise<void> {
    const { rows } = await q.query<{ period_start: string; s: string }>(
      'SELECT period_start, sum(days) AS s FROM balance_movements WHERE leave_request_id = $1 GROUP BY period_start',
      [requestId],
    );
    for (const r of rows) {
      const held = Number(r.s);
      if (held < 0)
        await this.movement(q, {
          employeeId: e.id,
          typeId: type.id,
          period: r.period_start,
          days: -held,
          reason: 'cancelled',
          requestId,
          key: `cancelled:${requestId}:${-held}`,
        });
    }
  }

  async movements(q: Q, employeeId: string, leaveTypeId?: string) {
    const { rows } = await q.query<MovementRow>(
      `SELECT * FROM balance_movements WHERE employee_id = $1 AND ($2::uuid IS NULL OR leave_type_id = $2) ORDER BY at DESC, id`,
      [employeeId, leaveTypeId ?? null],
    );
    return rows.map(movementJson);
  }

  async adjust(q: Q, e: EmployeeRow, type: LeaveTypeRow, days: number, note: string, by: string) {
    const rule = ruleFor(type, e.site_id);
    const period = periodStart(this.clock.today(), startsOn(rule));
    const key = `adjustment:${newId()}`;
    await this.movement(q, {
      employeeId: e.id,
      typeId: type.id,
      period,
      days,
      reason: 'adjustment',
      note,
      by,
      key,
    });
    const { rows } = await q.query<MovementRow>(
      'SELECT * FROM balance_movements WHERE employee_id = $1 AND leave_type_id = $2 AND key = $3',
      [e.id, type.id, key],
    );
    return movementJson(rows[0]);
  }
}

const movementJson = (r: MovementRow) => ({
  id: r.id,
  at: r.at.toISOString(),
  leaveTypeId: r.leave_type_id,
  days: Number(r.days),
  reason: r.reason,
  leaveRequestId: r.leave_request_id,
  note: r.note,
  by: r.by_user,
});
