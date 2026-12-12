import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { type AuthUser, Db, Fga, Outbox } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Access, type Lens } from '../access';
import { Clock } from '../clock';
import { Effects } from '../effects';
import { requireHr } from '../employees/employees.service';
import { type EmployeeRow, findByUserId, findEmployee, UUID } from '../employees/model';
import { EmployeeViews } from '../employees/views';
import { Urns } from '../urns';
import {
  asBody,
  type Body,
  bad,
  bool,
  date,
  eachDay,
  isDay,
  newId,
  num,
  oneOf,
  type Queryable,
  str,
  weekday,
} from '../util';
import { type AccrualRule, BalancesService, type LeaveTypeRow } from './balances.service';
import { countDays, frenchHolidays } from './calendar';

interface HolidayRow {
  id: string;
  site_id: string;
  date: string;
  name: string;
  source: string;
}

export interface RequestRow {
  id: string;
  employee_id: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  half_day_start: boolean;
  half_day_end: boolean;
  days: string;
  status: 'pending' | 'approved' | 'refused' | 'cancelled' | 'correction_pending';
  comment: string | null;
  proof_file_urn: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  decision_reason: string | null;
  correction: {
    startDate: string;
    endDate: string;
    halfDayStart: boolean;
    halfDayEnd: boolean;
    comment?: string;
  } | null;
  created_by: string;
  created_at: Date;
}

const FR_DEFAULTS: Array<Omit<LeaveTypeRow, 'id' | 'rule_set'>> = [
  {
    code: 'fr:paid',
    name: 'Congés payés',
    unit: 'half-day',
    counting: 'mon-sat',
    requires_proof: false,
    keeps_balance: true,
    accrual_rules: [
      {
        siteId: null,
        frequency: 'monthly',
        amount: 2.5,
        cap: 30,
        carryOverMax: 0,
        carryOverExpiresOn: null,
        periodStartsOn: '06-01',
      },
    ],
  },
  {
    code: 'fr:rtt',
    name: 'RTT',
    unit: 'half-day',
    counting: 'mon-fri',
    requires_proof: false,
    keeps_balance: true,
    accrual_rules: [
      {
        siteId: null,
        frequency: 'none',
        amount: 0,
        cap: null,
        carryOverMax: 0,
        carryOverExpiresOn: null,
        periodStartsOn: '01-01',
      },
    ],
  },
  {
    code: 'fr:sick',
    name: 'Maladie',
    unit: 'day',
    counting: 'mon-sat',
    requires_proof: true,
    keeps_balance: false,
    accrual_rules: [],
  },
  {
    code: 'fr:unpaid',
    name: 'Sans solde',
    unit: 'half-day',
    counting: 'mon-fri',
    requires_proof: false,
    keeps_balance: false,
    accrual_rules: [],
  },
  // The statutory days of the special leaves (Code du travail, art. L3142-4): they are per event, not accrued.
  {
    code: 'fr:marriage',
    name: 'Congé spécial : mariage',
    unit: 'day',
    counting: 'mon-fri',
    requires_proof: true,
    keeps_balance: false,
    accrual_rules: [{ siteId: null, frequency: 'per-event', amount: 4 }],
  },
  {
    code: 'fr:birth',
    name: 'Congé spécial : naissance',
    unit: 'day',
    counting: 'mon-fri',
    requires_proof: true,
    keeps_balance: false,
    accrual_rules: [{ siteId: null, frequency: 'per-event', amount: 3 }],
  },
  {
    code: 'fr:death',
    name: 'Congé spécial : décès',
    unit: 'day',
    counting: 'mon-fri',
    requires_proof: true,
    keeps_balance: false,
    accrual_rules: [{ siteId: null, frequency: 'per-event', amount: 3 }],
  },
];

const GENERIC_DEFAULTS: typeof FR_DEFAULTS = [
  {
    code: 'generic:yearly',
    name: 'Congés annuels',
    unit: 'day',
    counting: 'mon-fri',
    requires_proof: false,
    keeps_balance: true,
    accrual_rules: [
      {
        siteId: null,
        frequency: 'yearly',
        amount: 0,
        cap: null,
        carryOverMax: null,
        carryOverExpiresOn: null,
        periodStartsOn: '01-01',
      },
    ],
  },
  {
    code: 'generic:sick',
    name: 'Congé maladie',
    unit: 'day',
    counting: 'mon-fri',
    requires_proof: true,
    keeps_balance: false,
    accrual_rules: [],
  },
  {
    code: 'generic:unpaid',
    name: 'Congé sans solde',
    unit: 'day',
    counting: 'mon-fri',
    requires_proof: false,
    keeps_balance: false,
    accrual_rules: [],
  },
];

const RULE_FREQUENCIES = ['monthly', 'yearly', 'per-event', 'none'] as const;
const MONTH_DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

@Injectable()
export class LeaveService {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly urns: Urns,
    private readonly clock: Clock,
    private readonly balances: BalancesService,
    private readonly views: EmployeeViews,
  ) {}

  // ---- leave types ----

  typeJson = (t: LeaveTypeRow) => ({
    id: t.id,
    name: t.name,
    unit: t.unit,
    counting: t.counting,
    requiresProof: t.requires_proof,
    keepsBalance: t.keeps_balance,
    ruleSet: t.rule_set,
    accrualRules: t.accrual_rules,
  });

  async types(): Promise<LeaveTypeRow[]> {
    const { rows } = await this.db.query<LeaveTypeRow>('SELECT * FROM leave_types ORDER BY lower(name)');
    return rows;
  }

  async typeById(id: string | undefined, q: Queryable = this.db): Promise<LeaveTypeRow> {
    const { rows } = await q.query<LeaveTypeRow>('SELECT * FROM leave_types WHERE id = $1', [
      id && UUID.test(id) ? id : null,
    ]);
    if (!rows[0]) bad('unknown leave type');
    return rows[0];
  }

  private rules(b: Body): AccrualRule[] {
    const list =
      b.accrualRules === undefined
        ? []
        : Array.isArray(b.accrualRules)
          ? b.accrualRules
          : bad('accrualRules must be a list');
    return (list as unknown[]).map((r) => {
      const o = asBody(r);
      const periodStartsOn = str(o, 'periodStartsOn') ?? '01-01';
      const expires = str(o, 'carryOverExpiresOn') ?? null;
      if (!MONTH_DAY.test(periodStartsOn) || (expires && !MONTH_DAY.test(expires)))
        bad('periodStartsOn and carryOverExpiresOn are MM-DD');
      const amount = num(o, 'amount', true) as number;
      if (amount < 0) bad('amount cannot be negative');
      return {
        siteId: str(o, 'siteId') ?? null,
        frequency: oneOf(o, 'frequency', RULE_FREQUENCIES, true) as AccrualRule['frequency'],
        amount,
        cap: num(o, 'cap') ?? null,
        carryOverMax: num(o, 'carryOverMax') ?? null,
        carryOverExpiresOn: expires,
        periodStartsOn,
      };
    });
  }

  private typeParams(raw: unknown) {
    const b = asBody(raw);
    return [
      str(b, 'name', true),
      oneOf(b, 'unit', ['day', 'half-day'] as const, true),
      oneOf(b, 'counting', ['mon-fri', 'mon-sat'] as const, true),
      bool(b, 'requiresProof') ?? false,
      bool(b, 'keepsBalance') ?? true,
      JSON.stringify(this.rules(b)),
    ];
  }

  async createType(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const { rows } = await this.db.query<LeaveTypeRow>(
      "INSERT INTO leave_types (id, name, unit, counting, requires_proof, keeps_balance, accrual_rules, rule_set) VALUES ($1, $2, $3, $4, $5, $6, $7, 'generic') RETURNING *",
      [newId(), ...this.typeParams(raw)],
    );
    return this.typeJson(rows[0]);
  }

  async updateType(lens: Lens, id: string, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const { rows } = await this.db.query<LeaveTypeRow>(
      'UPDATE leave_types SET name = $2, unit = $3, counting = $4, requires_proof = $5, keeps_balance = $6, accrual_rules = $7 WHERE id = $1 RETURNING *',
      [UUID.test(id) ? id : null, ...this.typeParams(raw)],
    );
    if (!rows[0]) throw new NotFoundException('unknown type');
    return this.typeJson(rows[0]);
  }

  async deleteType(lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    if (!UUID.test(id)) throw new NotFoundException('unknown type');
    const used = await this.db.query(
      'SELECT 1 FROM leave_requests WHERE leave_type_id = $1 UNION ALL SELECT 1 FROM balance_movements WHERE leave_type_id = $1 LIMIT 1',
      [id],
    );
    if (used.rowCount) throw new ConflictException('requests or balances use this type');
    await this.db.query('DELETE FROM leave_types WHERE id = $1', [id]);
  }

  async addDefaults(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const ruleSet = oneOf(asBody(raw), 'ruleSet', ['fr', 'generic'] as const, true) as 'fr' | 'generic';
    for (const t of ruleSet === 'fr' ? FR_DEFAULTS : GENERIC_DEFAULTS) {
      await this.db.query(
        `INSERT INTO leave_types (id, code, name, unit, counting, requires_proof, keeps_balance, accrual_rules, rule_set)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (code) DO NOTHING`,
        [
          newId(),
          t.code,
          t.name,
          t.unit,
          t.counting,
          t.requires_proof,
          t.keeps_balance,
          JSON.stringify(t.accrual_rules),
          ruleSet,
        ],
      );
    }
    return (await this.types()).map(this.typeJson);
  }

  // ---- public holidays ----

  holidayJson = (h: HolidayRow) => ({
    id: h.id,
    siteId: h.site_id,
    date: h.date,
    name: h.name,
    source: h.source,
  });

  /** France is computed: a French site with no holiday yet for a year gets the eleven national ones. */
  private async fillFrance(siteId: string, year: number) {
    const { rows } = await this.db.query<{ country: string }>('SELECT country FROM sites WHERE id = $1', [
      siteId,
    ]);
    if (rows[0]?.country !== 'FR') return;
    const have = await this.db.query(
      'SELECT 1 FROM holidays WHERE site_id = $1 AND date BETWEEN $2 AND $3 LIMIT 1',
      [siteId, `${year}-01-01`, `${year}-12-31`],
    );
    if (have.rowCount) return;
    await this.insertFrance(siteId, year);
  }

  private async insertFrance(siteId: string, year: number) {
    for (const h of frenchHolidays(year)) {
      await this.db.query(
        "INSERT INTO holidays (id, site_id, date, name, source) VALUES ($1, $2, $3, $4, 'import') ON CONFLICT (site_id, date) DO NOTHING",
        [newId(), siteId, h.date, h.name],
      );
    }
  }

  async holidays(siteId: string, year: number) {
    if (!UUID.test(siteId)) throw new NotFoundException('unknown site');
    await this.fillFrance(siteId, year);
    const { rows } = await this.db.query<HolidayRow>(
      'SELECT * FROM holidays WHERE site_id = $1 AND date BETWEEN $2 AND $3 ORDER BY date',
      [siteId, `${year}-01-01`, `${year}-12-31`],
    );
    return rows.map(this.holidayJson);
  }

  async createHoliday(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const siteId = str(b, 'siteId', true) as string;
    if (!UUID.test(siteId)) bad('unknown siteId');
    try {
      const { rows } = await this.db.query<HolidayRow>(
        "INSERT INTO holidays (id, site_id, date, name, source) VALUES ($1, $2, $3, $4, 'manual') RETURNING *",
        [newId(), siteId, date(b, 'date', true), str(b, 'name', true)],
      );
      return this.holidayJson(rows[0]);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === '23505') throw new ConflictException('the site already has a holiday that day');
      if (code === '23503') bad('unknown siteId');
      throw err;
    }
  }

  async deleteHoliday(lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    if (UUID.test(id)) await this.db.query('DELETE FROM holidays WHERE id = $1', [id]);
  }

  async importHolidays(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const siteId = str(b, 'siteId', true) as string;
    const year = num(b, 'year', true) as number;
    oneOf(b, 'country', ['FR'] as const, true);
    if (!Number.isInteger(year) || !UUID.test(siteId)) bad('year and siteId are invalid');
    const site = await this.db.query('SELECT 1 FROM sites WHERE id = $1', [siteId]);
    if (!site.rowCount) bad('unknown siteId');
    await this.insertFrance(siteId, year);
    return this.holidays(siteId, year);
  }

  async holidaySet(siteId: string | null, from: string, to: string): Promise<Set<string>> {
    if (!siteId) return new Set();
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) await this.fillFrance(siteId, y);
    const { rows } = await this.db.query<{ date: string }>(
      'SELECT date FROM holidays WHERE site_id = $1 AND date BETWEEN $2 AND $3',
      [siteId, from, to],
    );
    return new Set(rows.map((r) => r.date));
  }

  // ---- balances ----

  private async withBalanceAccess(lens: Lens, id: string): Promise<EmployeeRow> {
    const e = await findEmployee(this.db, id);
    if (!e) throw new NotFoundException('unknown employee');
    if (!(await lens.seesBalances(e)))
      throw new ForbiddenException("not allowed to see this person's balances");
    return e;
  }

  async employeeBalances(user: AuthUser, lens: Lens, id: string) {
    const e = await this.withBalanceAccess(lens, id);
    const out = [];
    for (const t of (await this.types()).filter((t) => t.keeps_balance))
      out.push(await this.balances.balance(this.db, e, t));
    if (e.user_id !== user.id) await this.views.log(user.id, e.id, ['balance'], 'view');
    return out;
  }

  async movements(user: AuthUser, lens: Lens, id: string, leaveTypeId?: string) {
    const e = await this.withBalanceAccess(lens, id);
    if (e.user_id !== user.id) await this.views.log(user.id, e.id, ['balance'], 'view');
    return this.balances.movements(this.db, id, leaveTypeId);
  }

  async adjust(user: AuthUser, lens: Lens, id: string, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const e = await findEmployee(this.db, id);
    if (!e) throw new NotFoundException('unknown employee');
    const type = await this.typeById(str(b, 'leaveTypeId', true));
    const days = num(b, 'days', true) as number;
    if (days === 0) bad('days cannot be zero');
    const movement = await this.balances.adjust(
      this.db,
      e,
      type,
      days,
      str(b, 'note', true) as string,
      user.id,
    );
    await this.views.log(user.id, id, ['balance'], 'edit');
    return movement;
  }

  /** Daily: the accruals of everybody employed. */
  async accrueAll(): Promise<void> {
    const types = (await this.types()).filter((t) => t.keeps_balance);
    const { rows } = await this.db.query<{ id: string }>(
      "SELECT id FROM employees WHERE status IN ('validated', 'active')",
    );
    for (const r of rows) {
      const e = (await findEmployee(this.db, r.id)) as EmployeeRow;
      for (const t of types) await this.balances.accrue(this.db, e, t);
    }
  }

  // ---- requests: the check before sending ----

  requestJson = (r: RequestRow, withProof: boolean) => ({
    id: r.id,
    urn: this.urns.leave(r.id),
    employeeId: r.employee_id,
    leaveTypeId: r.leave_type_id,
    startDate: r.start_date,
    endDate: r.end_date,
    halfDayStart: r.half_day_start,
    halfDayEnd: r.half_day_end,
    days: Number(r.days),
    status: r.status,
    comment: r.comment,
    ...(withProof ? { proofFileUrn: r.proof_file_urn } : {}),
    decidedBy: r.decided_by,
    decidedAt: r.decided_at?.toISOString() ?? null,
    decisionReason: r.decision_reason,
    correction: r.correction,
    createdAt: r.created_at.toISOString(),
  });

  /** Whose leave this is: the caller's own, or somebody else's when hr or admin. */
  private async target(user: AuthUser, lens: Lens, b: Body): Promise<EmployeeRow> {
    const id = str(b, 'employeeId');
    if (id) {
      const e = await findEmployee(this.db, id);
      if (!e) throw new NotFoundException('unknown employee');
      if (e.user_id !== user.id && !(await lens.hrOrAdmin()))
        throw new ForbiddenException("asking for somebody else's leave needs hr or admin");
      return e;
    }
    const mine = await findByUserId(this.db, user.id);
    if (!mine) throw new NotFoundException('the signed-in user has no People record');
    return mine;
  }

  private parseRequest(b: Body) {
    const startDate = date(b, 'startDate', true) as string;
    const endDate = date(b, 'endDate', true) as string;
    if (endDate < startDate) bad('endDate is before startDate');
    return {
      startDate,
      endDate,
      halfDayStart: bool(b, 'halfDayStart') ?? false,
      halfDayEnd: bool(b, 'halfDayEnd') ?? false,
    };
  }

  async preview(user: AuthUser, lens: Lens, raw: unknown) {
    const b = asBody(raw);
    const e = await this.target(user, lens, b);
    return this.check(
      e,
      await this.typeById(str(b, 'leaveTypeId', true)),
      this.parseRequest(b),
      str(b, 'proofFileUrn') ?? null,
      null,
    );
  }

  private async check(
    e: EmployeeRow,
    type: LeaveTypeRow,
    r: { startDate: string; endDate: string; halfDayStart: boolean; halfDayEnd: boolean },
    proof: string | null,
    ignoreRequestId: string | null,
  ) {
    const holidays = await this.holidaySet(e.site_id, r.startDate, r.endDate);
    const days = countDays({
      start: r.startDate,
      end: r.endDate,
      counting: type.counting,
      unit: type.unit,
      halfDayStart: r.halfDayStart,
      halfDayEnd: r.halfDayEnd,
      holidays,
    });
    const { rows: overlapRows } = await this.db.query<{ id: string }>(
      `SELECT id FROM leave_requests WHERE employee_id = $1 AND status IN ('pending', 'approved', 'correction_pending')
         AND start_date <= $3 AND end_date >= $2 AND id::text <> COALESCE($4, '')`,
      [e.id, r.startDate, r.endDate, ignoreRequestId],
    );
    const balanceAfter = type.keeps_balance
      ? Math.round(((await this.balances.balance(this.db, e, type)).balance - days) * 100) / 100
      : null;
    const blocking: string[] = [];
    if (days === 0) blocking.push('no-working-day');
    if (balanceAfter !== null && balanceAfter < 0) blocking.push('insufficient-balance');
    if (overlapRows.length) blocking.push('overlap');
    if (type.requires_proof && !proof) blocking.push('proof-required');
    return {
      days,
      balanceAfter,
      overlaps: overlapRows.map((o) => o.id),
      teamLoad: await this.teamLoad(e, r.startDate, r.endDate),
      blocking,
    };
  }

  /** For each day of the period, how many of the person's team are already away. */
  private async teamLoad(e: EmployeeRow, from: string, to: string) {
    const team = e.team_ids[0];
    const days = eachDay(from, to);
    if (!team) return days.map((date) => ({ date, absent: 0, teamSize: 1 }));
    const { rows: members } = await this.db.query<{ id: string }>(
      "SELECT e.id FROM employee_teams m JOIN employees e ON e.id = m.employee_id WHERE m.team_id = $1 AND e.status IN ('validated', 'active')",
      [team],
    );
    const { rows: away } = await this.db.query<{ employee_id: string; start_date: string; end_date: string }>(
      `SELECT employee_id, start_date, end_date FROM leave_requests WHERE status IN ('approved', 'correction_pending') AND employee_id = ANY($1::uuid[])
         AND employee_id <> $2 AND start_date <= $4 AND end_date >= $3`,
      [members.map((m) => m.id), e.id, from, to],
    );
    const size = Math.max(1, members.length + (members.some((m) => m.id === e.id) ? 0 : 1));
    return days.map((date) => ({
      date,
      absent: new Set(
        away.filter((a) => a.start_date <= date && a.end_date >= date).map((a) => a.employee_id),
      ).size,
      teamSize: size,
    }));
  }

  // ---- requests: creating, reading ----

  async create(user: AuthUser, lens: Lens, raw: unknown) {
    const b = asBody(raw);
    const e = await this.target(user, lens, b);
    const type = await this.typeById(str(b, 'leaveTypeId', true));
    const r = this.parseRequest(b);
    const proof = str(b, 'proofFileUrn') ?? null;
    const check = await this.check(e, type, r, proof, null);
    if (check.blocking.length)
      throw new UnprocessableEntityException({ blocking: check.blocking, message: 'the request is blocked' });
    // A sick leave is a declaration, not a request: nobody has to approve it.
    const declared = type.requires_proof && !type.keeps_balance;
    const id = newId();
    const effects = new Effects();
    await this.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO leave_requests (id, employee_id, leave_type_id, start_date, end_date, half_day_start, half_day_end, days, status, comment, proof_file_urn, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $11)`,
        [
          id,
          e.id,
          type.id,
          r.startDate,
          r.endDate,
          r.halfDayStart,
          r.halfDayEnd,
          check.days,
          str(b, 'comment') ?? null,
          proof,
          user.id,
        ],
      );
      effects.write.push(...this.access.leaveTuples(id, e.id));
      if (declared) await this.decide(tx, user, id, 'approved', null);
    });
    await effects.apply(this.access);
    return this.requestJson(await this.row(id), await lens.hrOrAdmin());
  }

  async row(id: string, q: Queryable = this.db, lock = false): Promise<RequestRow> {
    const { rows } = await q.query<RequestRow>(
      `SELECT * FROM leave_requests WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
      [UUID.test(id) ? id : null],
    );
    if (!rows[0]) throw new NotFoundException('unknown request');
    return rows[0];
  }

  private async mayView(user: AuthUser, lens: Lens, id: string): Promise<boolean> {
    return (await lens.admin()) || this.fga.check(`user:${user.id}`, 'viewer', `leave:${id}`);
  }

  async get(user: AuthUser, lens: Lens, id: string) {
    const r = await this.row(id);
    if (!(await this.mayView(user, lens, id))) throw new ForbiddenException();
    return this.requestJson(r, await lens.hrOrAdmin());
  }

  async list(user: AuthUser, lens: Lens, q: Record<string, string | undefined>) {
    const scope = q.scope ?? 'mine';
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    if (scope === 'mine') {
      const mine = await findByUserId(this.db, user.id);
      where.push(`r.employee_id = ${p(mine?.id ?? null)}`);
    } else if (scope === 'team') {
      where.push(`r.employee_id = ANY(${p([...(await lens.managedIds())])}::uuid[])`);
    } else if (scope === 'all') {
      requireHr(await lens.hrOrAdmin());
    } else bad('scope must be mine, team or all');
    if (q.employeeId) where.push(`r.employee_id::text = ${p(q.employeeId)}`);
    if (q.status)
      where.push(
        `r.status = ${p(oneOf({ s: q.status }, 's', ['pending', 'approved', 'refused', 'cancelled', 'correction_pending'] as const))}`,
      );
    if (q.from) where.push(`r.end_date >= ${p(isDay(q.from) ? q.from : bad('from must be a date'))}`);
    if (q.to) where.push(`r.start_date <= ${p(isDay(q.to) ? q.to : bad('to must be a date'))}`);
    const { rows } = await this.db.query<RequestRow>(
      `SELECT r.* FROM leave_requests r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.created_at DESC`,
      params,
    );
    const withProof = await lens.hrOrAdmin();
    return rows.map((r) => this.requestJson(r, withProof));
  }

  // ---- requests: deciding ----

  /** Manager of the person, hr or admin, and never the person themself. */
  private async mayDecide(user: AuthUser, lens: Lens, r: RequestRow, e: EmployeeRow): Promise<boolean> {
    if (e.user_id === user.id) return false;
    return (await lens.admin()) || this.fga.check(`user:${user.id}`, 'approver', `leave:${r.id}`);
  }

  private async eventData(r: RequestRow, e: EmployeeRow) {
    return {
      leaveUrn: this.urns.leave(r.id),
      employeeUrn: this.urns.employee(e.id),
      userId: e.user_id,
      startDate: r.start_date,
      endDate: r.end_date,
      halfDayStart: r.half_day_start,
      halfDayEnd: r.half_day_end,
      days: Number(r.days),
      refs: [],
    };
  }

  /** The transition itself, inside a transaction (also used by a declared sick leave). */
  private async decide(
    tx: PoolClient,
    user: AuthUser,
    id: string,
    to: 'approved' | 'refused',
    reason: string | null,
  ): Promise<void> {
    const r = await this.row(id, tx, true);
    const e = (await findEmployee(tx, r.employee_id)) as EmployeeRow;
    const type = await this.typeById(r.leave_type_id, tx);
    if (to === 'approved' && r.status === 'correction_pending' && r.correction) {
      await this.applyCorrection(tx, user, r, e, type);
      return;
    }
    if (to === 'refused' && r.status === 'correction_pending') {
      await tx.query(
        "UPDATE leave_requests SET status = 'approved', correction = NULL, decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1",
        [id, user.id, reason],
      );
      return;
    }
    await tx.query(
      'UPDATE leave_requests SET status = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1',
      [id, to, user.id, reason],
    );
    if (to === 'approved' && type.keeps_balance)
      await this.balances.take(tx, e, type, id, Number(r.days), r.start_date);
    const type_ = to === 'approved' ? 'app.tunako.people.leave.approved' : 'app.tunako.people.leave.refused';
    await this.outbox.add(tx, type_, this.urns.leave(id), await this.eventData(r, e), user.id);
  }

  private async applyCorrection(
    tx: PoolClient,
    user: AuthUser,
    r: RequestRow,
    e: EmployeeRow,
    type: LeaveTypeRow,
  ) {
    const c = r.correction as NonNullable<RequestRow['correction']>;
    const holidays = await this.holidaySet(e.site_id, c.startDate, c.endDate);
    const days = countDays({
      start: c.startDate,
      end: c.endDate,
      counting: type.counting,
      unit: type.unit,
      halfDayStart: c.halfDayStart,
      halfDayEnd: c.halfDayEnd,
      holidays,
    });
    if (type.keeps_balance) {
      await this.balances.refund(tx, e, type, r.id);
      await this.balances.take(tx, e, type, r.id, days, c.startDate, 'correction');
    }
    await tx.query(
      `UPDATE leave_requests SET status = 'approved', correction = NULL, start_date = $2, end_date = $3, half_day_start = $4, half_day_end = $5,
         days = $6, decided_by = $7, decided_at = now() WHERE id = $1`,
      [r.id, c.startDate, c.endDate, c.halfDayStart, c.halfDayEnd, days, user.id],
    );
    const after = await this.row(r.id, tx);
    await this.outbox.add(
      tx,
      'app.tunako.people.leave.approved',
      this.urns.leave(r.id),
      await this.eventData(after, e),
      user.id,
    );
  }

  async approve(user: AuthUser, lens: Lens, id: string) {
    const r = await this.row(id);
    const e = (await findEmployee(this.db, r.employee_id)) as EmployeeRow;
    if (!(await this.mayDecide(user, lens, r, e)))
      throw new ForbiddenException('not allowed to decide on this request');
    if (r.status === 'approved') return this.requestJson(r, await lens.hrOrAdmin());
    if (r.status === 'refused' || r.status === 'cancelled')
      throw new ConflictException(`the request is already ${r.status}`);
    if (r.status === 'correction_pending' && !(await lens.hrOrAdmin()))
      throw new ForbiddenException('a correction is approved by hr');
    await this.db.tx((tx) => this.decide(tx, user, id, 'approved', null));
    return this.requestJson(await this.row(id), await lens.hrOrAdmin());
  }

  async refuse(user: AuthUser, lens: Lens, id: string, raw: unknown) {
    const r = await this.row(id);
    const e = (await findEmployee(this.db, r.employee_id)) as EmployeeRow;
    if (!(await this.mayDecide(user, lens, r, e)))
      throw new ForbiddenException('not allowed to decide on this request');
    if (r.status === 'refused') return this.requestJson(r, await lens.hrOrAdmin());
    if (r.status === 'approved' || r.status === 'cancelled')
      throw new ConflictException(`the request is already ${r.status}`);
    if (r.status === 'correction_pending' && !(await lens.hrOrAdmin()))
      throw new ForbiddenException('a correction is decided by hr');
    const reason = raw ? (str(asBody(raw), 'reason') ?? null) : null;
    await this.db.tx((tx) => this.decide(tx, user, id, 'refused', reason));
    return this.requestJson(await this.row(id), await lens.hrOrAdmin());
  }

  async cancel(user: AuthUser, lens: Lens, id: string) {
    const r = await this.row(id);
    const e = (await findEmployee(this.db, r.employee_id)) as EmployeeRow;
    if (e.user_id !== user.id && !(await lens.hrOrAdmin()))
      throw new ForbiddenException('not the person, hr or admin');
    if (r.status === 'cancelled') return this.requestJson(r, await lens.hrOrAdmin());
    if (r.status === 'refused') throw new ConflictException('the request was refused');
    if (r.start_date <= this.clock.today())
      throw new ConflictException('the leave has started, ask for a correction');
    const wasApproved = r.status === 'approved' || r.status === 'correction_pending';
    await this.db.tx(async (tx) => {
      const type = await this.typeById(r.leave_type_id, tx);
      await tx.query("UPDATE leave_requests SET status = 'cancelled', correction = NULL WHERE id = $1", [id]);
      await this.balances.refund(tx, e, type, id);
      if (wasApproved)
        await this.outbox.add(
          tx,
          'app.tunako.people.leave.cancelled',
          this.urns.leave(id),
          await this.eventData(r, e),
          user.id,
        );
    });
    return this.requestJson(await this.row(id), await lens.hrOrAdmin());
  }

  async correction(user: AuthUser, lens: Lens, id: string, raw: unknown) {
    const b = asBody(raw);
    const r = await this.row(id);
    const e = (await findEmployee(this.db, r.employee_id)) as EmployeeRow;
    if (e.user_id !== user.id) throw new ForbiddenException('only the person asks for a correction');
    if (r.status !== 'approved') throw new ConflictException('only an approved leave can be corrected');
    const c = this.parseRequest(b);
    await this.db.query(
      "UPDATE leave_requests SET status = 'correction_pending', correction = $2 WHERE id = $1",
      [id, JSON.stringify({ ...c, comment: str(b, 'comment') })],
    );
    return this.requestJson(await this.row(id), await lens.hrOrAdmin());
  }

  // ---- the team calendar ----

  async absences(lens: Lens, q: Record<string, string | undefined>) {
    const from = q.from && isDay(q.from) ? q.from : bad('from is required');
    const to = q.to && isDay(q.to) ? q.to : bad('to is required');
    if (to < from) bad('to is before from');
    if (!(await lens.member())) throw new ForbiddenException();
    const params: unknown[] = [from, to];
    const filters: string[] = [];
    if (q.teamUrn)
      filters.push(
        `e.id IN (SELECT employee_id FROM employee_teams WHERE team_id::text = $${params.push(q.teamUrn.split(':').pop())})`,
      );
    if (q.siteId) filters.push(`e.site_id::text = $${params.push(q.siteId)}`);
    const { rows } = await this.db.query<{
      employee_id: string;
      name: string;
      user_id: string | null;
      start_date: string;
      end_date: string;
      half_day_start: boolean;
      half_day_end: boolean;
      leave_type_id: string;
    }>(
      `SELECT r.employee_id, e.name, e.user_id, r.start_date, r.end_date, r.half_day_start, r.half_day_end, r.leave_type_id
       FROM leave_requests r JOIN employees e ON e.id = r.employee_id
       WHERE r.status IN ('approved', 'correction_pending') AND r.start_date <= $2 AND r.end_date >= $1
         AND e.status IN ('validated', 'active') ${filters.map((f) => `AND ${f}`).join(' ')} ORDER BY r.start_date, e.name`,
      params,
    );
    const hrAdmin = await lens.hrOrAdmin();
    const managed = await lens.managedIds();
    const items = rows.map((r) => ({
      employeeId: r.employee_id,
      name: r.name,
      startDate: r.start_date,
      endDate: r.end_date,
      halfDayStart: r.half_day_start,
      halfDayEnd: r.half_day_end,
      // A colleague sees that somebody is away, not why: a sick leave is confidential.
      ...(hrAdmin || managed.has(r.employee_id) || r.user_id === lens.userId
        ? { leaveTypeId: r.leave_type_id }
        : {}),
    }));
    return { items, alertDays: await this.alertDays(from, to, q.teamUrn) };
  }

  /** The days when a team with a threshold has that share (or more) of its people away. */
  private async alertDays(from: string, to: string, teamUrn?: string) {
    const { rows: teams } = await this.db.query<{ id: string; absence_alert_percent: number }>(
      'SELECT id, absence_alert_percent FROM teams WHERE absence_alert_percent IS NOT NULL AND ($1::text IS NULL OR id::text = $1)',
      [teamUrn?.split(':').pop() ?? null],
    );
    const out: Array<{ date: string; teamUrn: string; absent: number; teamSize: number }> = [];
    for (const t of teams) {
      const { rows: members } = await this.db.query<{ id: string }>(
        "SELECT e.id FROM employee_teams m JOIN employees e ON e.id = m.employee_id WHERE m.team_id = $1 AND e.status IN ('validated', 'active')",
        [t.id],
      );
      if (members.length === 0) continue;
      const { rows: away } = await this.db.query<{
        employee_id: string;
        start_date: string;
        end_date: string;
      }>(
        "SELECT employee_id, start_date, end_date FROM leave_requests WHERE status IN ('approved', 'correction_pending') AND employee_id = ANY($1::uuid[]) AND start_date <= $3 AND end_date >= $2",
        [members.map((m) => m.id), from, to],
      );
      for (const date of eachDay(from, to)) {
        if ([0, 6].includes(weekday(date))) continue;
        const absent = new Set(
          away.filter((a) => a.start_date <= date && a.end_date >= date).map((a) => a.employee_id),
        ).size;
        if ((absent * 100) / members.length >= t.absence_alert_percent)
          out.push({ date, teamUrn: this.urns.team(t.id), absent, teamSize: members.length });
      }
    }
    return out;
  }
}
