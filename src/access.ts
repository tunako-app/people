import { Inject, Injectable, Logger } from '@nestjs/common';
import { Db, Fga, TUNAKO_CONFIG, type TunakoConfig, type Tuple } from '@tunako/nest';
import { type EmployeeRow } from './employees/model';

export const SECTIONS = ['contact', 'job', 'contract', 'emergency', 'personal'] as const;
export type Section = (typeof SECTIONS)[number];
export type Level = 'all' | 'manager' | 'hr' | 'self';
export type Visibility = Record<Section, Level>;

export const DEFAULT_VISIBILITY: Visibility = {
  contact: 'all',
  job: 'all',
  contract: 'manager',
  emergency: 'hr',
  personal: 'hr',
};

// The relation of the OpenFGA `employee` type that each level asks for (see stack/openfga/model.fga).
const RELATION: Record<Exclude<Level, 'all'>, string> = {
  manager: 'manager_viewer',
  hr: 'hr_viewer',
  self: 'self_viewer',
};

/** What the roles and the section levels say about one signed-in user. One per request, memoizing its answers. */
export class Lens {
  private memo = new Map<string, Promise<unknown>>();

  constructor(
    private readonly fga: Fga,
    private readonly org: string,
    readonly userId: string,
    readonly visibility: Visibility,
  ) {}

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.memo.has(key)) this.memo.set(key, load());
    return this.memo.get(key) as Promise<T>;
  }

  private role = (relation: string) =>
    this.once(`role:${relation}`, () => this.fga.check(`user:${this.userId}`, relation, this.org));

  member = () => this.role('member');
  admin = () => this.role('admin');
  hr = () => this.role('hr');
  dpo = () => this.role('dpo');
  director = () => this.role('director');
  async hrOrAdmin(): Promise<boolean> {
    return (await this.admin()) || (await this.hr());
  }

  /** The employee ids this user is the manager of (the `manager` tuples). */
  managedIds = () =>
    this.once(
      'managed',
      async () => new Set(await this.fga.listObjects(`user:${this.userId}`, 'manager', 'employee')),
    );

  private viewers = (relation: string) =>
    this.once(
      `viewers:${relation}`,
      async () => new Set(await this.fga.listObjects(`user:${this.userId}`, relation, 'employee')),
    );

  /** May this user read a section of this record? The person always can; an admin can but for `self` levels. */
  async sees(emp: Pick<EmployeeRow, 'id' | 'user_id'>, section: Section): Promise<boolean> {
    if (emp.user_id !== null && emp.user_id === this.userId) return true;
    const level = this.visibility[section];
    if (level === 'all') return this.member();
    if (level === 'self') return false;
    if (await this.admin()) return true;
    return (await this.viewers(RELATION[level])).has(emp.id);
  }

  /** The balances of a person: the person, their manager, hr (the model's `manager_viewer`), or an admin. */
  async seesBalances(emp: Pick<EmployeeRow, 'id' | 'user_id'>): Promise<boolean> {
    if (emp.user_id === this.userId || (await this.admin())) return true;
    return this.fga.check(`user:${this.userId}`, 'manager_viewer', `employee:${emp.id}`);
  }

  async managerOf(employeeId: string): Promise<boolean> {
    return (await this.managedIds()).has(employeeId);
  }
}

@Injectable()
export class Access {
  private readonly log = new Logger('Access');
  readonly org: string;

  constructor(
    private readonly fga: Fga,
    private readonly db: Db,
    @Inject(TUNAKO_CONFIG) cfg: TunakoConfig,
  ) {
    this.org = `organization:${cfg.org}`;
  }

  async visibility(): Promise<Visibility> {
    const { rows } = await this.db.query<{ value: Partial<Visibility> }>(
      "SELECT value FROM settings WHERE key = 'visibility'",
    );
    return { ...DEFAULT_VISIBILITY, ...(rows[0]?.value ?? {}) };
  }

  async lens(userId: string): Promise<Lens> {
    return new Lens(this.fga, this.org, userId, await this.visibility());
  }

  /** The tuples that say who a record is: its organization, the person, the manager. */
  employeeTuples(e: Pick<EmployeeRow, 'id' | 'user_id'>, managerUserId: string | null): Tuple[] {
    const object = `employee:${e.id}`;
    const tuples: Tuple[] = [{ user: this.org, relation: 'org', object }];
    if (e.user_id) tuples.push({ user: `user:${e.user_id}`, relation: 'person', object });
    if (managerUserId) tuples.push({ user: `user:${managerUserId}`, relation: 'manager', object });
    return tuples;
  }

  leaveTuples(leaveId: string, employeeId: string): Tuple[] {
    return [
      { user: this.org, relation: 'org', object: `leave:${leaveId}` },
      { user: `employee:${employeeId}`, relation: 'employee', object: `leave:${leaveId}` },
    ];
  }

  roleTuples(role: string, userIds: string[]): Tuple[] {
    return userIds.map((u) => ({ user: `user:${u}`, relation: role, object: this.org }));
  }

  /**
   * Written AFTER the transaction commits (OpenFGA is not in it). A failure is logged and healed by the
   * full rewrite at boot (`reconcileTuples`), so a crash between commit and write is not forever.
   */
  async write(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.write(tuples);
    } catch (err) {
      this.log.error(`could not write ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  async remove(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.delete(tuples);
    } catch (err) {
      this.log.error(`could not delete ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  /** Rewrites every tuple this app owns from its tables. Idempotent. */
  async reconcileTuples(): Promise<number> {
    const tuples: Tuple[] = [];
    const { rows: emps } = await this.db.query<{
      id: string;
      user_id: string | null;
      manager_user: string | null;
    }>(
      `SELECT e.id, e.user_id, m.user_id AS manager_user FROM employees e LEFT JOIN employees m ON m.id = e.manager_id`,
    );
    for (const e of emps) tuples.push(...this.employeeTuples(e, e.manager_user));
    const { rows: leaves } = await this.db.query<{ id: string; employee_id: string }>(
      'SELECT id, employee_id FROM leave_requests',
    );
    for (const l of leaves) tuples.push(...this.leaveTuples(l.id, l.employee_id));
    const { rows: roles } = await this.db.query<{ role: string; user_id: string }>(
      'SELECT role, user_id FROM role_assignments',
    );
    for (const r of roles) tuples.push(...this.roleTuples(r.role, [r.user_id]));
    for (let i = 0; i < tuples.length; i += 50) await this.fga.write(tuples.slice(i, i + 50));
    return tuples.length;
  }
}
