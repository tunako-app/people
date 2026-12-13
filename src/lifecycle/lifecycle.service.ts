import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Apps, Db, Outbox } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Access, type Lens } from '../access';
import { Clock } from '../clock';
import { Effects } from '../effects';
import { joinedData, leftData, type TemplateRow } from '../employees/events';
import { type EmployeeRow, findEmployee, findEmployees } from '../employees/model';
import { type Lang, tr } from '../i18n';
import { Urns } from '../urns';
import { addDays, type Body, bad, date, dayInZone, newId, oneOf, type Queryable, str } from '../util';

export type Phase = 'arrival' | 'departure';

// The apps that take part, in the order of the board. Devices only when a computer was asked for. Sign takes no
// part (it has nothing to prepare for a person: it would stay "pending" for ever). Docs reports only when it has
// onboarding templates to copy, so it is not awaited: its report still shows when it comes.
const ARRIVAL_APPS = ['id', 'mail', 'chat', 'drive', 'notes', 'tasks', 'vault', 'expenses', 'devices', 'crm'];
const DEPARTURE_APPS = ['id', 'mail', 'chat', 'drive', 'tasks', 'crm', 'expenses', 'vault', 'devices'];

// Who does a departure line: the manager for what is theirs to hand over, IT for accounts and hardware.
const DEPARTURE_ASSIGNEE: Record<string, 'manager' | 'it'> = {
  id: 'it',
  vault: 'it',
  devices: 'it',
  mail: 'manager',
  chat: 'manager',
  drive: 'manager',
  tasks: 'manager',
  crm: 'manager',
  expenses: 'manager',
};

export const DEFAULT_LANG: Lang = process.env.PEOPLE_LANG === 'en' ? 'en' : 'fr';

export interface ChecklistRow {
  id: string;
  employee_id: string;
  phase: Phase;
  title: string;
  assignee: 'manager' | 'it' | 'hr' | 'employee' | 'person';
  assignee_id: string | null;
  due_on: string;
  status: 'open' | 'done';
  done_at: Date | null;
  source: string;
  app: string | null;
  task_urn: string | null;
}

export interface DepartureInput {
  endsAt: Date;
  reason: string | null;
  successors: Record<string, string>;
  immediate: boolean;
}

@Injectable()
export class LifecycleService {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly apps: Apps,
    private readonly urns: Urns,
    private readonly clock: Clock,
    private readonly access: Access,
  ) {}

  // ---- arrival ----

  private arrivalApps(e: EmployeeRow): string[] {
    return ARRIVAL_APPS.filter((a) => this.apps.isEnabled(a) && (a !== 'devices' || e.needs_computer));
  }

  async template(
    tx: Queryable,
    id: string | null,
  ): Promise<(TemplateRow & { tasks: TemplateTask[] }) | null> {
    if (!id) return null;
    const { rows } = await tx.query<TemplateRow & { tasks: TemplateTask[] }>(
      'SELECT computer_profile, software, vaults, group_ids, tasks FROM job_templates WHERE id = $1',
      [id],
    );
    return rows[0] ?? null;
  }

  /** At validation: one pending line per app that takes part, and the checklist the job template asks for. */
  async startArrival(
    tx: PoolClient,
    e: EmployeeRow,
    template: (TemplateRow & { tasks: TemplateTask[] }) | null,
  ): Promise<void> {
    for (const app of this.arrivalApps(e)) await this.pendingStep(tx, e.id, 'arrival', app);
    const manager = e.manager_id ? await findEmployee(tx, e.manager_id) : null;
    for (const task of template?.tasks ?? []) {
      await this.insertItem(tx, {
        employeeId: e.id,
        phase: 'arrival',
        title: task.title,
        assignee: task.assignee,
        assigneeId: task.assignee === 'manager' ? (manager?.user_id ?? null) : null,
        dueOn: addDays(e.start_date, task.dueOffsetDays),
        source: 'template',
      });
    }
  }

  private async pendingStep(tx: PoolClient, employeeId: string, phase: Phase, app: string) {
    await tx.query(
      `INSERT INTO lifecycle_steps (employee_id, phase, app, status) VALUES ($1, $2, $3, 'pending')
       ON CONFLICT DO NOTHING`,
      [employeeId, phase, app],
    );
  }

  async insertItem(
    tx: Queryable,
    i: {
      employeeId: string;
      phase: Phase;
      title: string;
      assignee: string;
      assigneeId?: string | null;
      dueOn: string;
      source: 'template' | 'app' | 'manual';
      app?: string | null;
    },
  ): Promise<string> {
    const id = newId();
    await tx.query(
      `INSERT INTO checklist_items (id, employee_id, phase, title, assignee, assignee_id, due_on, source, app)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        i.employeeId,
        i.phase,
        i.title,
        i.assignee,
        i.assigneeId ?? null,
        i.dueOn,
        i.source,
        i.app ?? null,
      ],
    );
    return id;
  }

  // ---- the tracking board ----

  async board(e: EmployeeRow, phase: Phase) {
    const order = (phase === 'arrival' ? ARRIVAL_APPS : DEPARTURE_APPS).filter(
      (a) => a !== 'devices' || e.needs_computer,
    );
    const { rows } = await this.db.query<{
      app: string;
      status: string;
      reason: string | null;
      updated_at: Date;
    }>('SELECT app, status, reason, updated_at FROM lifecycle_steps WHERE employee_id = $1 AND phase = $2', [
      e.id,
      phase,
    ]);
    const byApp = new Map(rows.map((r) => [r.app, r]));
    // An app that reported without being on the list (a newer one) still shows.
    for (const r of rows) if (!order.includes(r.app)) order.push(r.app);
    return order.map((app) => {
      const row = byApp.get(app);
      if (!this.apps.isEnabled(app))
        return { app, phase, status: 'not-enabled', reason: null, updatedAt: null };
      return {
        app,
        phase,
        status: row?.status ?? 'pending',
        reason: row?.reason ?? null,
        updatedAt: row?.updated_at.toISOString() ?? null,
      };
    });
  }

  /** A failed step runs again: the event goes out a second time with a new id (every consumer is idempotent). */
  async retry(actor: string, employeeId: string, app: string, phase: Phase): Promise<void> {
    const effects = await this.db.tx(async (tx) => {
      const e = await findEmployee(tx, employeeId);
      if (!e) throw new NotFoundException('unknown employee');
      const { rows } = await tx.query(
        'SELECT status FROM lifecycle_steps WHERE employee_id = $1 AND phase = $2 AND app = $3 FOR UPDATE',
        [e.id, phase, app],
      );
      if (rows[0]?.status !== 'failed') throw new ConflictException('the step is not failed');
      await tx.query(
        "UPDATE lifecycle_steps SET status = 'pending', reason = NULL, updated_at = now() WHERE employee_id = $1 AND phase = $2 AND app = $3",
        [e.id, phase, app],
      );
      if (phase === 'arrival') {
        const template = await this.template(tx, e.job_template_id);
        await this.outbox.add(
          tx,
          'app.tunako.people.employee.joined',
          this.urns.employee(e.id),
          joinedData(this.urns, e, template),
          actor,
        );
      } else {
        await this.outbox.add(
          tx,
          'app.tunako.people.employee.left',
          this.urns.employee(e.id),
          leftData(
            this.urns,
            e,
            e.ends_at ?? this.clock.now(),
            e.departure_immediate,
            e.departure_successors,
          ),
          actor,
        );
      }
      return new Effects();
    });
    await effects.apply(this.access);
  }

  // ---- departure, planned or immediate ----

  /** The manager takes over what the leaver owned when nobody was named. */
  private async withDefaultSuccessors(tx: PoolClient, e: EmployeeRow, named: Record<string, string>) {
    const manager = e.manager_id ? await findEmployee(tx, e.manager_id) : null;
    if (!manager?.user_id) return named;
    // `notes` too: Notes hands the leaver's wiki pages and the read access to their archived personal space to the
    // successor of its own name, and without one it can only report that nobody was named.
    return {
      drive: manager.user_id,
      crm: manager.user_id,
      tasks: manager.user_id,
      notes: manager.user_id,
      ...named,
    };
  }

  /**
   * Records the departure (or moves it): date, line per app, direct reports to the leaver's manager, the
   * `left` event once per moment. Runs in the caller's transaction; the OpenFGA effects go back to it.
   */
  async depart(
    tx: PoolClient,
    actor: string,
    id: string,
    input: DepartureInput,
    effects: Effects,
  ): Promise<EmployeeRow> {
    const e = await findEmployee(tx, id);
    if (!e) throw new NotFoundException('unknown employee');
    if (e.status === 'draft') throw new ConflictException('a draft has no departure: delete it');
    const sameMoment =
      e.ends_at?.getTime() === input.endsAt.getTime() && e.departure_immediate === input.immediate;
    const { rows } = await tx.query<{ time_zone: string }>('SELECT time_zone FROM sites WHERE id = $1', [
      e.site_id,
    ]);
    const endDate = dayInZone(input.endsAt, rows[0]?.time_zone);
    const successors = await this.withDefaultSuccessors(tx, e, input.successors);
    const gone = input.immediate || input.endsAt <= this.clock.now();
    await tx.query(
      `UPDATE employees SET ends_at = $2, end_date = $3, departure_reason = $4, departure_immediate = $5,
         departure_successors = $6, status = $7, updated_at = now() WHERE id = $1`,
      [
        id,
        input.endsAt,
        endDate,
        input.reason,
        input.immediate,
        JSON.stringify(successors),
        gone ? 'left' : e.status,
      ],
    );
    await this.reassignReports(tx, e, effects);
    await this.startDeparture(tx, e, endDate);
    const after = (await findEmployee(tx, id)) as EmployeeRow;
    if (!sameMoment) {
      await this.outbox.add(
        tx,
        'app.tunako.people.employee.left',
        this.urns.employee(id),
        leftData(this.urns, after, input.endsAt, input.immediate, successors),
        actor,
      );
    }
    return after;
  }

  private async reassignReports(tx: PoolClient, leaver: EmployeeRow, effects: Effects) {
    const { rows } = await tx.query<{ id: string; user_id: string | null }>(
      'SELECT id, user_id FROM employees WHERE manager_id = $1',
      [leaver.id],
    );
    if (rows.length === 0) return;
    const boss = leaver.manager_id ? await findEmployee(tx, leaver.manager_id) : null;
    await tx.query('UPDATE employees SET manager_id = $2, updated_at = now() WHERE manager_id = $1', [
      leaver.id,
      leaver.manager_id,
    ]);
    for (const r of rows) {
      if (leaver.user_id)
        effects.remove.push({
          user: `user:${leaver.user_id}`,
          relation: 'manager',
          object: `employee:${r.id}`,
        });
      if (boss?.user_id)
        effects.write.push({ user: `user:${boss.user_id}`, relation: 'manager', object: `employee:${r.id}` });
    }
  }

  private async startDeparture(tx: PoolClient, e: EmployeeRow, dueOn: string) {
    const manager = e.manager_id ? await findEmployee(tx, e.manager_id) : null;
    const lines: Array<{ app: string | null; assignee: 'manager' | 'it' | 'hr'; title: string }> =
      DEPARTURE_APPS.filter((a) => this.apps.isEnabled(a)).map((app) => ({
        app,
        assignee: DEPARTURE_ASSIGNEE[app],
        title: tr(DEFAULT_LANG, `dep_${app}` as 'dep_id'),
      }));
    lines.push({ app: null, assignee: 'hr', title: tr(DEFAULT_LANG, 'dep_hr') });
    for (const l of lines) {
      const { rowCount } = await tx.query(
        "SELECT 1 FROM checklist_items WHERE employee_id = $1 AND phase = 'departure' AND source = 'app' AND app IS NOT DISTINCT FROM $2",
        [e.id, l.app],
      );
      if (rowCount) continue;
      await this.insertItem(tx, {
        employeeId: e.id,
        phase: 'departure',
        title: l.title,
        assignee: l.assignee,
        assigneeId: l.assignee === 'manager' ? (manager?.user_id ?? null) : null,
        dueOn,
        source: 'app',
        app: l.app,
      });
      if (l.app) await this.pendingStep(tx, e.id, 'departure', l.app);
    }
  }

  /** A planned departure, as one call: the transaction and then the OpenFGA effects. */
  async leaveRecord(actor: string, id: string, input: DepartureInput): Promise<EmployeeRow> {
    const effects = new Effects();
    const row = await this.db.tx((tx) => this.depart(tx, actor, id, input, effects));
    await effects.apply(this.access);
    return row;
  }

  /** The strong form: access cut now, logged, announced in the To do list of team, admins and director for a week. */
  async leaveNow(
    actor: string,
    id: string,
    body: { reason: string | null; successors: Record<string, string> },
  ): Promise<EmployeeRow> {
    const effects = new Effects();
    const row = await this.db.tx(async (tx) => {
      const after = await this.depart(
        tx,
        actor,
        id,
        { endsAt: this.clock.now(), reason: body.reason, successors: body.successors, immediate: true },
        effects,
      );
      await tx.query(
        "INSERT INTO notices (id, employee_id, team_ids, actor_id, expires_at) VALUES ($1, $2, $3, $4, now() + interval '7 days')",
        [newId(), id, JSON.stringify(after.team_ids), actor],
      );
      await tx.query(
        "INSERT INTO access_log (actor_id, employee_id, section, action) VALUES ($1, $2, 'contract', 'edit')",
        [actor, id],
      );
      return after;
    });
    await effects.apply(this.access);
    return row;
  }

  // ---- checklists ----

  async items(employeeId: string, phase: Phase): Promise<ChecklistRow[]> {
    const { rows } = await this.db.query<ChecklistRow>(
      'SELECT * FROM checklist_items WHERE employee_id = $1 AND phase = $2 ORDER BY due_on, created_at',
      [employeeId, phase],
    );
    return rows;
  }

  async canSeeChecklist(lens: Lens, e: EmployeeRow): Promise<boolean> {
    return (await lens.hrOrAdmin()) || (await lens.managerOf(e.id));
  }

  /** Who may tick an item: whoever it is assigned to (by role or by name), hr, admin. */
  async canTick(lens: Lens, item: ChecklistRow, e: EmployeeRow): Promise<boolean> {
    if (await lens.hrOrAdmin()) return true;
    if (item.assignee_id === lens.userId) return true;
    if (item.assignee === 'manager') return lens.managerOf(e.id);
    if (item.assignee === 'employee') return e.user_id === lens.userId;
    return false;
  }

  async updateItem(lens: Lens, e: EmployeeRow, itemId: string, b: Body): Promise<ChecklistRow> {
    const { rows } = await this.db.query<ChecklistRow>(
      'SELECT * FROM checklist_items WHERE id = $1 AND employee_id = $2',
      [itemId, e.id],
    );
    const item = rows[0];
    if (!item) throw new NotFoundException('unknown item');
    if (!(await this.canTick(lens, item, e))) throw new ForbiddenException();
    const status = oneOf(b, 'status', ['open', 'done'] as const);
    const dueOn = date(b, 'dueOn');
    const changesPlan = 'assigneeId' in b || dueOn !== undefined || 'taskUrn' in b;
    if (changesPlan && !(await lens.hrOrAdmin()) && !(await lens.managerOf(e.id)))
      throw new ForbiddenException();
    const assigneeId =
      'assigneeId' in b ? (b.assigneeId === null ? null : (str(b, 'assigneeId') ?? null)) : item.assignee_id;
    const assignee = assigneeId && assigneeId !== item.assignee_id ? 'person' : item.assignee;
    const taskUrn =
      'taskUrn' in b ? (b.taskUrn === null ? null : (str(b, 'taskUrn') ?? null)) : item.task_urn;
    const { rows: out } = await this.db.query<ChecklistRow>(
      `UPDATE checklist_items SET status = $2, done_at = CASE WHEN $2 = 'done' THEN COALESCE(done_at, now()) ELSE NULL END,
         assignee_id = $3, assignee = $6, due_on = $4, task_urn = $5 WHERE id = $1 RETURNING *`,
      [itemId, status ?? item.status, assigneeId, dueOn ?? item.due_on, taskUrn, assignee],
    );
    return out[0];
  }

  async addItem(lens: Lens, e: EmployeeRow, b: Body): Promise<ChecklistRow> {
    if (!(await this.canSeeChecklist(lens, e))) throw new ForbiddenException();
    const phase = oneOf(b, 'phase', ['arrival', 'departure'] as const, true) as Phase;
    const assignee = oneOf(
      b,
      'assignee',
      ['manager', 'it', 'hr', 'employee', 'person'] as const,
      true,
    ) as string;
    const assigneeId = str(b, 'assigneeId') ?? null;
    if (assignee === 'person' && !assigneeId) bad('assigneeId is required for a person');
    const id = await this.insertItem(this.db, {
      employeeId: e.id,
      phase,
      title: str(b, 'title', true) as string,
      assignee,
      assigneeId,
      dueOn: date(b, 'dueOn', true) as string,
      source: 'manual',
    });
    const { rows } = await this.db.query<ChecklistRow>('SELECT * FROM checklist_items WHERE id = $1', [id]);
    return rows[0];
  }

  // ---- secrets and equipment ----

  async secrets(employeeId: string) {
    if (!this.apps.isEnabled('vault')) return [];
    const { rows } = await this.db.query<{
      id: string;
      secret_urn: string;
      title: string;
      status: string;
      renewed_at: Date | null;
    }>('SELECT * FROM secrets_to_renew WHERE employee_id = $1 ORDER BY title', [employeeId]);
    return rows.map(secretJson);
  }

  async setSecretStatus(employeeId: string, secretId: string, status: 'to_renew' | 'renewed') {
    const { rows } = await this.db.query<{
      id: string;
      secret_urn: string;
      title: string;
      status: string;
      renewed_at: Date | null;
    }>(
      `UPDATE secrets_to_renew SET status = $3, renewed_at = CASE WHEN $3 = 'renewed' THEN now() ELSE NULL END
       WHERE id = $2 AND employee_id = $1 RETURNING *`,
      [employeeId, secretId, status],
    );
    if (!rows[0]) throw new NotFoundException('unknown secret');
    return secretJson(rows[0]);
  }

  async many(ids: string[]) {
    return findEmployees(this.db, ids);
  }
}

export interface TemplateTask {
  title: string;
  assignee: 'manager' | 'it' | 'hr' | 'employee';
  dueOffsetDays: number;
}

const secretJson = (r: {
  id: string;
  secret_urn: string;
  title: string;
  status: string;
  renewed_at: Date | null;
}) => ({
  id: r.id,
  secretUrn: r.secret_urn,
  title: r.title,
  status: r.status,
  renewedAt: r.renewed_at?.toISOString() ?? null,
});

export const checklistJson = (r: ChecklistRow) => ({
  id: r.id,
  phase: r.phase,
  title: r.title,
  assignee: r.assignee,
  assigneeId: r.assignee_id,
  dueOn: r.due_on,
  status: r.status,
  doneAt: r.done_at?.toISOString() ?? null,
  source: r.source,
  taskUrn: r.task_urn,
});
