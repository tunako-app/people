import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type AuthUser, Db, Outbox } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Access, type Lens, SECTIONS, type Section } from '../access';
import { Clock } from '../clock';
import { Effects } from '../effects';
import { csvLine } from '../imports/csv';
import { LifecycleService } from '../lifecycle/lifecycle.service';
import { idOfUrn, Urns } from '../urns';
import {
  addDays,
  asBody,
  type Body,
  bad,
  bool,
  date,
  has,
  isDay,
  newId,
  oneOf,
  type Queryable,
  str,
  strings,
} from '../util';
import { joinedData } from './events';
import {
  EMPLOYEE_SELECT,
  type EmployeeRow,
  ENDS,
  findByUserId,
  findEmployee,
  setTeams,
  TYPES,
  UUID,
} from './model';
import { type Employee, EmployeeViews } from './views';

export interface ListFilters {
  q?: string;
  status?: string;
  teamUrn?: string;
  siteId?: string;
  type?: string;
  managerId?: string;
  startedFrom?: string;
  startedTo?: string;
}

// Body key -> column, for the plain fields (teams are handled apart).
const COLUMNS: Record<string, { column: string; section: Section; json?: boolean }> = {
  name: { column: 'name', section: 'job' },
  email: { column: 'email', section: 'contact' },
  phone: { column: 'phone', section: 'contact' },
  jobTitle: { column: 'job_title', section: 'job' },
  type: { column: 'type', section: 'job' },
  managerId: { column: 'manager_id', section: 'job' },
  siteId: { column: 'site_id', section: 'job' },
  contractType: { column: 'contract_type', section: 'contract' },
  startDate: { column: 'start_date', section: 'contract' },
  probationEndDate: { column: 'probation_end_date', section: 'contract' },
  endDate: { column: 'end_date', section: 'contract' },
  needsComputer: { column: 'needs_computer', section: 'job' },
  sponsorId: { column: 'sponsor_id', section: 'job' },
  jobTemplateId: { column: 'job_template_id', section: 'job' },
  emergencyContact: { column: 'emergency_contact', section: 'emergency', json: true },
  personalAddress: { column: 'personal_address', section: 'personal' },
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function requireHr(allowed: boolean): void {
  if (!allowed) throw new ForbiddenException('hr or admin only');
}

@Injectable()
export class EmployeesService {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly urns: Urns,
    private readonly clock: Clock,
    private readonly views: EmployeeViews,
    private readonly lifecycle: LifecycleService,
  ) {}

  // ---- reading ----

  async load(id: string): Promise<EmployeeRow> {
    const row = await findEmployee(this.db, id);
    if (!row) throw new NotFoundException('unknown employee');
    return row;
  }

  /** A draft exists for hr and admin only: for anybody else it is not found. */
  async loadVisible(id: string, lens: Lens): Promise<EmployeeRow> {
    const row = await this.load(id);
    if (row.status === 'draft' && !(await lens.hrOrAdmin())) throw new NotFoundException('unknown employee');
    return row;
  }

  async rows(f: ListFilters, lens: Lens): Promise<EmployeeRow[]> {
    const status = f.status ?? 'current';
    if ((status === 'draft' || status === 'all') && !(await lens.hrOrAdmin())) {
      throw new ForbiddenException('drafts are for hr and admin');
    }
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    if (status === 'current') where.push("e.status IN ('validated', 'active')");
    else if (status === 'former') where.push("e.status = 'left'");
    else if (status === 'draft') where.push("e.status = 'draft'");
    else if (status !== 'all') bad('status must be current, former, draft or all');
    if (f.q) {
      const m = p(like(f.q));
      where.push(`(e.name ILIKE ${m} OR e.job_title ILIKE ${m} OR e.email ILIKE ${m})`);
    }
    if (f.teamUrn)
      where.push(
        `e.id IN (SELECT employee_id FROM employee_teams WHERE team_id::text = ${p(idOfUrn(f.teamUrn))})`,
      );
    if (f.siteId) where.push(`e.site_id::text = ${p(f.siteId)}`);
    if (f.type) where.push(`e.type = ${p(f.type)}`);
    if (f.managerId) where.push(`e.manager_id::text = ${p(f.managerId)}`);
    if (f.startedFrom) where.push(`e.start_date >= ${p(f.startedFrom)}`);
    if (f.startedTo) where.push(`e.start_date <= ${p(f.startedTo)}`);
    const sql = `${EMPLOYEE_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY lower(e.name), e.id`;
    const { rows } = await this.db.query<EmployeeRow>(sql, params);
    return rows;
  }

  async list(user: AuthUser, lens: Lens, f: ListFilters): Promise<Employee[]> {
    const rows = await this.rows(f, lens);
    await this.views.log(user.id, null, ['list'], 'view');
    return this.views.many(rows, lens);
  }

  /** The list as CSV: each column only when the caller may read its section, and logged as a bulk export. */
  async exportCsv(user: AuthUser, lens: Lens, f: ListFilters): Promise<string> {
    const rows = await this.rows(f, lens);
    const { rows: teams } = await this.db.query<{ id: string; name: string }>('SELECT id, name FROM teams');
    const { rows: sites } = await this.db.query<{ id: string; name: string }>('SELECT id, name FROM sites');
    const names = new Map([...teams, ...sites].map((x) => [x.id, x.name]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const lines = [
      csvLine([
        'name',
        'email',
        'phone',
        'jobTitle',
        'type',
        'teams',
        'manager',
        'site',
        'startDate',
        'endDate',
      ]),
    ];
    for (const e of rows) {
      const contact = await lens.sees(e, 'contact');
      const job = await lens.sees(e, 'job');
      const contract = await lens.sees(e, 'contract');
      lines.push(
        csvLine([
          e.name,
          contact ? e.email : '',
          contact ? e.phone : '',
          job ? e.job_title : '',
          job ? e.type : '',
          job ? e.team_ids.map((t) => names.get(t)).join('|') : '',
          job ? (byId.get(e.manager_id ?? '')?.name ?? '') : '',
          job ? (names.get(e.site_id ?? '') ?? '') : '',
          contract ? e.start_date : '',
          contract ? e.end_date : '',
        ]),
      );
    }
    await this.views.log(user.id, null, ['list'], 'export');
    return `${lines.join('\n')}\n`;
  }

  async get(user: AuthUser, lens: Lens, id: string): Promise<Employee> {
    const row = await this.loadVisible(id, lens);
    const { employee, sections } = await this.views.shape(row, lens);
    await this.views.logView(user.id, id, sections);
    return employee;
  }

  async me(user: AuthUser, lens: Lens): Promise<Employee> {
    const row = await findByUserId(this.db, user.id);
    if (!row) throw new NotFoundException('no People record for this user');
    return (await this.views.shape(row, lens)).employee;
  }

  async reports(lens: Lens, id: string): Promise<Employee[]> {
    await this.loadVisible(id, lens);
    const rows = await this.rows({ managerId: id }, lens);
    return this.views.many(rows, lens);
  }

  async window(lens: Lens, kind: 'arrivals' | 'departures', from?: string, to?: string): Promise<Employee[]> {
    const start = from ?? this.clock.today();
    const end = to ?? addDays(start, 30);
    if (!isDay(start) || !isDay(end)) bad('from and to must be dates');
    const column = kind === 'arrivals' ? 'start_date' : 'end_date';
    const drafts = (await lens.hrOrAdmin()) ? '' : "AND e.status <> 'draft'";
    const { rows } = await this.db.query<EmployeeRow>(
      `${EMPLOYEE_SELECT} WHERE e.${column} BETWEEN $1 AND $2 ${drafts} ORDER BY e.${column}, lower(e.name)`,
      [start, end],
    );
    return this.views.many(rows, lens);
  }

  // ---- creating and validating ----

  private async checkRefs(q: Queryable, b: Body): Promise<string[]> {
    const teamIds = (strings(b, 'teamUrns') ?? []).map(idOfUrn);
    if (teamIds.some((id) => !UUID.test(id))) bad('teamUrns must be team URNs');
    for (const id of new Set(teamIds)) {
      const { rowCount } = await q.query('SELECT 1 FROM teams WHERE id = $1', [id]);
      if (!rowCount) bad(`unknown team ${id}`);
    }
    for (const [key, table] of [
      ['managerId', 'employees'],
      ['sponsorId', 'employees'],
      ['siteId', 'sites'],
      ['jobTemplateId', 'job_templates'],
    ] as const) {
      const v = b[key];
      if (typeof v !== 'string') continue;
      const { rowCount } = UUID.test(v)
        ? await q.query(`SELECT 1 FROM ${table} WHERE id = $1`, [v])
        : { rowCount: 0 };
      if (!rowCount) bad(`unknown ${key}`);
    }
    return [...new Set(teamIds)];
  }

  private checkShape(b: Body): void {
    const email = str(b, 'email');
    if (email && !EMAIL.test(email)) bad('email is not an address');
    oneOf(b, 'type', TYPES);
    for (const k of ['startDate', 'probationEndDate', 'endDate'] as const) date(b, k);
    bool(b, 'needsComputer');
    const ec = b.emergencyContact;
    if (ec !== undefined && ec !== null) {
      const o = asBody(ec);
      str(o, 'name', true);
      str(o, 'phone', true);
    }
  }

  /** Rules that depend on the whole record: who needs an end date or a sponsor, and the order of dates. */
  private checkRecord(e: {
    type: string;
    end_date: string | null;
    sponsor_id: string | null;
    start_date: string;
    probation_end_date: string | null;
  }): void {
    if (ENDS.has(e.type) && !e.end_date) bad(`endDate is required for a ${e.type}`);
    if (e.type === 'guest' && !e.sponsor_id) bad('sponsorId is required for a guest');
    if (e.end_date && e.end_date < e.start_date) bad('endDate is before startDate');
    if (e.probation_end_date && e.probation_end_date < e.start_date)
      bad('probationEndDate is before startDate');
  }

  async create(_user: AuthUser, lens: Lens, raw: unknown): Promise<Employee> {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    this.checkShape(b);
    const id = newId();
    const record = {
      type: str(b, 'type') ?? 'employee',
      end_date: str(b, 'endDate') ?? null,
      sponsor_id: str(b, 'sponsorId') ?? null,
      start_date: str(b, 'startDate', true) as string,
      probation_end_date: str(b, 'probationEndDate') ?? null,
    };
    this.checkRecord(record);
    const effects = new Effects();
    const row = await this.guard(() =>
      this.db.tx(async (tx) => {
        const teamIds = await this.checkRefs(tx, b);
        await tx.query(
          `INSERT INTO employees (id, name, email, phone, job_title, type, manager_id, site_id, contract_type, start_date,
             probation_end_date, end_date, needs_computer, sponsor_id, job_template_id, emergency_contact, personal_address)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [
            id,
            str(b, 'name', true),
            str(b, 'email')?.toLowerCase() ?? null,
            str(b, 'phone') ?? null,
            str(b, 'jobTitle', true),
            record.type,
            str(b, 'managerId') ?? null,
            str(b, 'siteId') ?? null,
            str(b, 'contractType') ?? null,
            record.start_date,
            record.probation_end_date,
            record.end_date,
            bool(b, 'needsComputer') ?? false,
            record.sponsor_id,
            str(b, 'jobTemplateId') ?? null,
            b.emergencyContact ? JSON.stringify(b.emergencyContact) : null,
            str(b, 'personalAddress') ?? null,
          ],
        );
        await setTeams(tx, id, teamIds);
        const created = (await findEmployee(tx, id)) as EmployeeRow;
        await this.tuplesFor(tx, created, effects);
        return created;
      }),
    );
    await effects.apply(this.access);
    return (await this.views.shape(row, lens)).employee;
  }

  /** The tuples of a record, with its manager's user when there is one. */
  private async tuplesFor(q: Queryable, e: EmployeeRow, effects: Effects): Promise<void> {
    const manager = e.manager_id ? await findEmployee(q, e.manager_id) : null;
    effects.write.push(...this.access.employeeTuples(e, manager?.user_id ?? null));
  }

  /** A unique-email clash is a 409, not a 500. */
  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new ConflictException('that work email or source id is already used');
      throw err;
    }
  }

  async validate(user: AuthUser, lens: Lens, id: string): Promise<Employee> {
    requireHr(await lens.hrOrAdmin());
    const effects = new Effects();
    const row = await this.db.tx(async (tx) => {
      const { rows } = await tx.query('SELECT status FROM employees WHERE id = $1 FOR UPDATE', [
        UUID.test(id) ? id : null,
      ]);
      if (!rows[0]) throw new NotFoundException('unknown employee');
      const current = (await findEmployee(tx, id)) as EmployeeRow;
      if (current.status !== 'draft') return current;
      if (!current.email) bad('the record has no work email');
      if (current.team_ids.length === 0) bad('the record has no team');
      const status = current.start_date <= this.clock.today() ? 'active' : 'validated';
      // A computer asked for is equipment to bring back at the departure (Devices reports the return).
      await tx.query(
        `UPDATE employees SET status = $2, validated_at = now(), validated_by = $3, updated_at = now(),
           probation = CASE WHEN probation_end_date IS NOT NULL THEN '{"status":"pending"}'::jsonb ELSE probation END,
           equipment_status = CASE WHEN needs_computer THEN 'assigned' ELSE equipment_status END WHERE id = $1`,
        [id, status, user.id],
      );
      const after = (await findEmployee(tx, id)) as EmployeeRow;
      const template = await this.lifecycle.template(tx, after.job_template_id);
      await this.lifecycle.startArrival(tx, after, template);
      await this.outbox.add(
        tx,
        'app.tunako.people.employee.joined',
        this.urns.employee(id),
        joinedData(this.urns, after, template),
        user.id,
      );
      await this.tuplesFor(tx, after, effects);
      return after;
    });
    await effects.apply(this.access);
    return (await this.views.shape(row, lens)).employee;
  }

  async remove(user: AuthUser, lens: Lens, id: string): Promise<void> {
    requireHr(await lens.hrOrAdmin());
    await this.db.tx(async (tx) => {
      const e = await findEmployee(tx, id);
      if (!e) throw new NotFoundException('unknown employee');
      const leaves = await tx.query('SELECT 1 FROM leave_requests WHERE employee_id = $1 LIMIT 1', [id]);
      if (e.user_id || e.status !== 'draft' || leaves.rowCount) {
        throw new ConflictException(
          'the employee has an account or leave history: record a departure instead',
        );
      }
      await tx.query('UPDATE teams SET lead_id = NULL WHERE lead_id = $1', [id]);
      await tx.query('DELETE FROM employees WHERE id = $1', [id]);
      await this.outbox.addDeleted(tx, this.urns.employee(id), user.id);
    });
  }

  // ---- editing ----

  private async createsCycle(q: Queryable, id: string, managerId: string): Promise<boolean> {
    const { rows } = await q.query<{ id: string }>(
      `WITH RECURSIVE chain AS (
         SELECT id, manager_id FROM employees WHERE id = $1
         UNION SELECT e.id, e.manager_id FROM employees e JOIN chain c ON e.id = c.manager_id)
       SELECT id FROM chain WHERE id = $2`,
      [managerId, id],
    );
    return rows.length > 0;
  }

  async update(user: AuthUser, lens: Lens, id: string, raw: unknown): Promise<Employee> {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    this.checkShape(b);
    const effectiveOn = date(b, 'effectiveOn') ?? this.clock.today();
    const effects = new Effects();
    const row = await this.guard(() =>
      this.db.tx(async (tx) => {
        const before = await findEmployee(tx, id);
        if (!before) throw new NotFoundException('unknown employee');
        const teamIds = has(b, 'teamUrns') ? await this.checkRefs(tx, b) : null;
        await this.checkRefs(tx, { ...b, teamUrns: undefined });
        const mid = b.managerId;
        if (typeof mid === 'string' && (mid === id || (await this.createsCycle(tx, id, mid))))
          bad('managerId would make a cycle');
        await this.applyPatch(tx, user, before, b, teamIds, effectiveOn, effects);
        return (await findEmployee(tx, id)) as EmployeeRow;
      }),
    );
    await effects.apply(this.access);
    await this.logEdit(user, id, b);
    return (await this.views.shape(row, lens)).employee;
  }

  /** A change of teams or job waits for its day; everything else applies now. */
  private async applyPatch(
    tx: PoolClient,
    user: AuthUser,
    before: EmployeeRow,
    b: Body,
    teamIds: string[] | null,
    effectiveOn: string,
    effects: Effects,
  ) {
    const waits = before.status !== 'draft' && effectiveOn > this.clock.today();
    const sets: string[] = [];
    const params: unknown[] = [before.id];
    const changed: string[] = [];
    const current = before as unknown as Record<string, unknown>;
    for (const [key, spec] of Object.entries(COLUMNS)) {
      if (!has(b, key)) continue;
      if (waits && key === 'jobTitle') continue;
      const value = spec.json && b[key] !== null ? JSON.stringify(b[key]) : b[key];
      const same = JSON.stringify(current[spec.column]) === JSON.stringify(spec.json ? b[key] : value);
      if (same || (key === 'email' && typeof value === 'string' && value.toLowerCase() === before.email))
        continue;
      params.push(key === 'email' && typeof value === 'string' ? value.toLowerCase() : value);
      sets.push(`${spec.column} = $${params.length}`);
      changed.push(key);
    }
    const merged = {
      ...before,
      ...Object.fromEntries(
        Object.entries(COLUMNS)
          .filter(([k]) => changed.includes(k))
          .map(([k, s]) => [s.column, b[k]]),
      ),
    };
    this.checkRecord(merged);
    if (sets.length)
      await tx.query(`UPDATE employees SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
    if (
      changed.includes('probationEndDate') &&
      b.probationEndDate &&
      !before.probation &&
      before.status !== 'draft'
    ) {
      await tx.query(`UPDATE employees SET probation = '{"status":"pending"}' WHERE id = $1`, [before.id]);
    }
    const teamChange = teamIds !== null && JSON.stringify(teamIds) !== JSON.stringify(before.team_ids);
    const jobChange = has(b, 'jobTitle') && b.jobTitle !== before.job_title;
    if (waits && (teamChange || jobChange)) {
      await tx.query(
        'INSERT INTO pending_changes (id, employee_id, effective_on, team_ids, job_title) VALUES ($1, $2, $3, $4, $5)',
        [
          newId(),
          before.id,
          effectiveOn,
          teamChange ? JSON.stringify(teamIds) : null,
          jobChange ? b.jobTitle : null,
        ],
      );
    } else if (teamChange) {
      await setTeams(tx, before.id, teamIds as string[]);
      changed.push('teamUrns');
    }
    if (changed.includes('managerId'))
      await this.moveManager(tx, before, b.managerId as string | null, effects);
    const after = (await findEmployee(tx, before.id)) as EmployeeRow;
    if (after.status === 'draft' || changed.length === 0) return;
    await this.outbox.add(
      tx,
      'app.tunako.people.employee.updated',
      this.urns.employee(before.id),
      { employeeUrn: this.urns.employee(before.id), changed, refs: [] },
      user.id,
    );
    if ((teamChange && !waits) || (jobChange && !waits))
      await this.emitTeamChanged(tx, before, after, user.id);
  }

  private async moveManager(tx: PoolClient, before: EmployeeRow, newId_: string | null, effects: Effects) {
    const old = before.manager_id ? await findEmployee(tx, before.manager_id) : null;
    const next = newId_ ? await findEmployee(tx, newId_) : null;
    if (old?.user_id)
      effects.remove.push({
        user: `user:${old.user_id}`,
        relation: 'manager',
        object: `employee:${before.id}`,
      });
    if (next?.user_id)
      effects.write.push({
        user: `user:${next.user_id}`,
        relation: 'manager',
        object: `employee:${before.id}`,
      });
  }

  private async emitTeamChanged(tx: Queryable, before: EmployeeRow, after: EmployeeRow, actor: string) {
    await this.outbox.add(
      tx as PoolClient,
      'app.tunako.people.employee.team.changed',
      this.urns.employee(after.id),
      {
        employeeUrn: this.urns.employee(after.id),
        userId: after.user_id,
        teamUrns: after.team_ids.map(this.urns.team),
        previousTeamUrns: before.team_ids.map(this.urns.team),
        jobTitle: after.job_title,
        refs: [],
      },
      actor,
    );
  }

  /** The day a waiting change of teams or job takes effect. Called by the daily job. */
  async applyDueChanges(today: string): Promise<number> {
    const { rows } = await this.db.query<{
      id: string;
      employee_id: string;
      team_ids: string[] | null;
      job_title: string | null;
    }>(
      'SELECT id, employee_id, team_ids, job_title FROM pending_changes WHERE effective_on <= $1 ORDER BY effective_on, created_at',
      [today],
    );
    for (const p of rows) {
      await this.db.tx(async (tx) => {
        const before = await findEmployee(tx, p.employee_id);
        await tx.query('DELETE FROM pending_changes WHERE id = $1', [p.id]);
        if (!before) return;
        const changed: string[] = [];
        if (p.job_title) {
          await tx.query('UPDATE employees SET job_title = $2, updated_at = now() WHERE id = $1', [
            before.id,
            p.job_title,
          ]);
          changed.push('jobTitle');
        }
        if (p.team_ids) {
          await setTeams(tx, before.id, p.team_ids);
          changed.push('teamUrns');
        }
        const after = (await findEmployee(tx, before.id)) as EmployeeRow;
        await this.outbox.add(
          tx,
          'app.tunako.people.employee.updated',
          this.urns.employee(before.id),
          { employeeUrn: this.urns.employee(before.id), changed, refs: [] },
          'system',
        );
        await this.emitTeamChanged(tx, before, after, 'system');
      });
    }
    return rows.length;
  }

  async patchMe(user: AuthUser, lens: Lens, raw: unknown): Promise<Employee> {
    const b = asBody(raw);
    const mine = await findByUserId(this.db, user.id);
    if (!mine) throw new NotFoundException('no People record for this user');
    const allowed: Body = {};
    for (const k of ['phone', 'personalAddress', 'emergencyContact']) if (has(b, k)) allowed[k] = b[k];
    this.checkShape(allowed);
    if (typeof allowed.phone === 'string') allowed.phone = allowed.phone.trim();
    const effects = new Effects();
    const row = await this.db.tx(async (tx) => {
      await this.applyPatch(tx, user, mine, allowed, null, this.clock.today(), effects);
      return (await findEmployee(tx, mine.id)) as EmployeeRow;
    });
    await this.logEdit(user, mine.id, allowed);
    return (await this.views.shape(row, lens)).employee;
  }

  /** Writes to the access log which sections an edit touched (the DPO reads it). */
  async logEdit(user: AuthUser, id: string, b: Body): Promise<void> {
    const sections = new Set<Section>();
    for (const [key, spec] of Object.entries(COLUMNS)) if (has(b, key)) sections.add(spec.section);
    if (has(b, 'teamUrns')) sections.add('job');
    await this.views.log(
      user.id,
      id,
      [...sections].filter((s) => SECTIONS.includes(s)),
      'edit',
    );
  }

  // ---- probation, contract, equipment, closing ----

  async decideProbation(user: AuthUser, lens: Lens, id: string, raw: unknown): Promise<Employee> {
    const b = asBody(raw);
    const e = await this.load(id);
    if (!(await lens.hrOrAdmin()) && !(await lens.managerOf(id)))
      throw new ForbiddenException('not the manager of the person');
    if (!e.probation) throw new NotFoundException('no probation period');
    const outcome = oneOf(b, 'outcome', ['confirmed', 'extended', 'not_confirmed'] as const, true) as string;
    const newEnd = date(b, 'newEndDate');
    if (outcome === 'extended' && !newEnd) bad('newEndDate is required to extend');
    const probation = {
      status: outcome,
      decidedBy: user.id,
      decidedAt: this.clock.now().toISOString(),
      comment: str(b, 'comment') ?? null,
    };
    await this.db.tx(async (tx) => {
      await tx.query(
        'UPDATE employees SET probation = $2, probation_end_date = COALESCE($3, probation_end_date), updated_at = now() WHERE id = $1',
        [id, JSON.stringify(probation), outcome === 'extended' ? newEnd : null],
      );
      await this.outbox.add(
        tx,
        'app.tunako.people.employee.updated',
        this.urns.employee(id),
        { employeeUrn: this.urns.employee(id), changed: ['probation'], refs: [] },
        user.id,
      );
    });
    return (await this.views.shape(await this.load(id), lens)).employee;
  }

  async probations(_user: AuthUser, lens: Lens, withinDays: number): Promise<Employee[]> {
    const until = addDays(this.clock.today(), withinDays);
    const all = await lens.hrOrAdmin();
    const managed = all ? null : [...(await lens.managedIds())];
    const { rows } = await this.db.query<EmployeeRow>(
      `${EMPLOYEE_SELECT} WHERE e.status IN ('validated', 'active') AND e.probation->>'status' IN ('pending', 'extended')
         AND e.probation_end_date <= $1 AND ($2::uuid[] IS NULL OR e.id = ANY($2::uuid[])) ORDER BY e.probation_end_date`,
      [until, managed],
    );
    return this.views.many(rows, lens);
  }

  async setContractDocument(user: AuthUser, lens: Lens, id: string, raw: unknown): Promise<Employee> {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const status = oneOf(b, 'status', ['none', 'sent', 'signed', 'refused'] as const, true);
    const e = await this.load(id);
    const doc = {
      status,
      fileUrn: str(b, 'fileUrn') ?? null,
      signRequestUrn: str(b, 'signRequestUrn') ?? null,
      signedAt: status === 'signed' ? (str(b, 'signedAt') ?? this.clock.now().toISOString()) : null,
    };
    await this.db.tx(async (tx) => {
      await tx.query('UPDATE employees SET contract_document = $2, updated_at = now() WHERE id = $1', [
        e.id,
        JSON.stringify(doc),
      ]);
      if (e.status !== 'draft')
        await this.outbox.add(
          tx,
          'app.tunako.people.employee.updated',
          this.urns.employee(id),
          { employeeUrn: this.urns.employee(id), changed: ['contractDocument'], refs: [] },
          user.id,
        );
    });
    return (await this.views.shape(await this.load(id), lens)).employee;
  }

  async setEquipment(lens: Lens, id: string, raw: unknown): Promise<Employee> {
    requireHr(await lens.hrOrAdmin());
    const status = oneOf(asBody(raw), 'status', ['none', 'assigned', 'returned'] as const, true);
    await this.load(id);
    await this.db.query(
      `UPDATE employees SET equipment_status = $2, equipment_returned_at = CASE WHEN $2 = 'returned' THEN now() ELSE NULL END, updated_at = now() WHERE id = $1`,
      [id, status],
    );
    return (await this.views.shape(await this.load(id), lens)).employee;
  }

  async closeDeparture(user: AuthUser, lens: Lens, id: string, raw: unknown): Promise<Employee> {
    requireHr(await lens.hrOrAdmin());
    const override = bool(raw === undefined || raw === null ? {} : asBody(raw), 'override') ?? false;
    const e = await this.load(id);
    if (!e.ends_at) throw new ConflictException('no departure is recorded');
    if (e.equipment_status === 'assigned' && !override)
      throw new ConflictException('the equipment has not come back');
    await this.db.tx(async (tx) => {
      await tx.query(
        'UPDATE employees SET departure_closed_at = COALESCE(departure_closed_at, now()), updated_at = now() WHERE id = $1',
        [id],
      );
    });
    await this.views.log(user.id, id, ['contract'], 'edit');
    return (await this.views.shape(await this.load(id), lens)).employee;
  }

  // ---- the photo of the card ----

  async setPhoto(
    user: AuthUser,
    lens: Lens,
    id: string,
    file: { buffer: Buffer; mimetype: string } | undefined,
  ): Promise<Employee> {
    const e = await this.load(id);
    if (!(await lens.hrOrAdmin()) && e.user_id !== user.id) throw new ForbiddenException();
    if (!file?.mimetype.startsWith('image/')) throw new BadRequestException('an image file is expected');
    await this.db.query(
      'UPDATE employees SET photo = $2, photo_type = $3, photo_version = photo_version + 1, updated_at = now() WHERE id = $1',
      [id, file.buffer, file.mimetype],
    );
    return (await this.views.shape(await this.load(id), lens)).employee;
  }

  async photo(id: string): Promise<{ photo: Buffer; photo_type: string } | null> {
    if (!UUID.test(id)) return null;
    const { rows } = await this.db.query<{ photo: Buffer | null; photo_type: string }>(
      'SELECT photo, photo_type FROM employees WHERE id = $1',
      [id],
    );
    return rows[0]?.photo ? (rows[0] as { photo: Buffer; photo_type: string }) : null;
  }

  // ---- automatic changes of state, run every few minutes ----

  /** Validated becomes active on the start day; a recorded departure becomes `left` at its moment; an end date triggers one. */
  async tick(today: string, now: Date): Promise<void> {
    await this.db.query(
      "UPDATE employees SET status = 'active', updated_at = now() WHERE status = 'validated' AND start_date <= $1",
      [today],
    );
    await this.db.query(
      "UPDATE employees SET status = 'left', updated_at = now() WHERE status IN ('validated', 'active') AND ends_at IS NOT NULL AND ends_at <= $1",
      [now],
    );
    const { rows } = await this.db.query<{ id: string; end_date: string }>(
      "SELECT id, end_date FROM employees WHERE status IN ('validated', 'active') AND ends_at IS NULL AND end_date IS NOT NULL AND end_date <= $1",
      [today],
    );
    for (const r of rows) {
      const effects = new Effects();
      // The end date came: the account expires with it (ID does it on its own), the checklist and event follow.
      await this.db.tx((tx) =>
        this.lifecycle.depart(
          tx,
          'system',
          r.id,
          { endsAt: new Date(`${r.end_date}T23:59:59Z`), reason: null, successors: {}, immediate: false },
          effects,
        ),
      );
      await effects.apply(this.access);
    }
    await this.applyDueChanges(today);
  }
}
