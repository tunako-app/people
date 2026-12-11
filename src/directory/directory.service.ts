import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { type AuthUser, Db, Outbox } from '@tunako/nest';
import type { PoolClient } from 'pg';
import type { Lens } from '../access';
import { EmployeesService, requireHr } from '../employees/employees.service';
import { UUID } from '../employees/model';
import { type Employee, EmployeeViews } from '../employees/views';
import { Urns } from '../urns';
import { asBody, type Body, bad, has, newId, num, oneOf, str, strings } from '../util';

interface SiteRow {
  id: string;
  name: string;
  country: string;
  time_zone: string;
}

interface TemplateRowShape {
  id: string;
  name: string;
  tasks: unknown;
  software: unknown;
  computer_profile: string | null;
  vaults: unknown;
  group_ids: unknown;
}

interface TeamRow {
  id: string;
  name: string;
  parent_id: string | null;
  lead_id: string | null;
  absence_alert_percent: number | null;
  member_count: string;
}

const TEAM_SELECT = `
  SELECT t.id, t.name, t.parent_id, t.lead_id, t.absence_alert_percent,
    (SELECT count(*) FROM employee_teams m JOIN employees e ON e.id = m.employee_id
      WHERE m.team_id = t.id AND e.status IN ('validated', 'active')) AS member_count
  FROM teams t`;

@Injectable()
export class DirectoryService {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly urns: Urns,
    private readonly employees: EmployeesService,
    private readonly views: EmployeeViews,
  ) {}

  // ---- teams ----

  teamJson = (t: TeamRow) => ({
    id: t.id,
    urn: this.urns.team(t.id),
    name: t.name,
    parentId: t.parent_id,
    leadId: t.lead_id,
    memberCount: Number(t.member_count),
    absenceAlertPercent: t.absence_alert_percent,
  });

  async teams() {
    const { rows } = await this.db.query<TeamRow>(`${TEAM_SELECT} ORDER BY lower(t.name)`);
    return rows.map(this.teamJson);
  }

  async team(id: string) {
    const { rows } = await this.db.query<TeamRow>(`${TEAM_SELECT} WHERE t.id = $1`, [
      UUID.test(id) ? id : null,
    ]);
    if (!rows[0]) throw new NotFoundException('unknown team');
    return this.teamJson(rows[0]);
  }

  private async checkTeamRefs(tx: PoolClient, id: string | null, b: Body) {
    const parent = b.parentId;
    if (typeof parent === 'string') {
      const { rowCount } = UUID.test(parent)
        ? await tx.query('SELECT 1 FROM teams WHERE id = $1', [parent])
        : { rowCount: 0 };
      if (!rowCount) bad('unknown parentId');
      const { rows } = await tx.query(
        `WITH RECURSIVE up AS (SELECT id, parent_id FROM teams WHERE id = $1
           UNION SELECT t.id, t.parent_id FROM teams t JOIN up ON t.id = up.parent_id) SELECT 1 FROM up WHERE id = $2`,
        [parent, id],
      );
      if (id && rows.length) bad('parentId would make a cycle');
    }
    const lead = b.leadId;
    if (typeof lead === 'string') {
      const { rowCount } = UUID.test(lead)
        ? await tx.query('SELECT 1 FROM employees WHERE id = $1', [lead])
        : { rowCount: 0 };
      if (!rowCount) bad('unknown leadId');
    }
    const alert = num(b, 'absenceAlertPercent');
    if (alert !== undefined && (!Number.isInteger(alert) || alert < 1 || alert > 100))
      bad('absenceAlertPercent is 1 to 100');
  }

  private async clash<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new ConflictException('the name is already used under this parent');
      throw err;
    }
  }

  async createTeam(user: AuthUser, lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const id = newId();
    await this.clash(() =>
      this.db.tx(async (tx) => {
        await this.checkTeamRefs(tx, null, b);
        await tx.query(
          'INSERT INTO teams (id, name, parent_id, lead_id, absence_alert_percent) VALUES ($1, $2, $3, $4, $5)',
          [
            id,
            str(b, 'name', true),
            str(b, 'parentId') ?? null,
            str(b, 'leadId') ?? null,
            num(b, 'absenceAlertPercent') ?? null,
          ],
        );
        const parent = str(b, 'parentId');
        await this.outbox.add(
          tx,
          'app.tunako.people.team.created',
          this.urns.team(id),
          {
            teamUrn: this.urns.team(id),
            name: str(b, 'name', true) as string,
            parentUrn: parent ? this.urns.team(parent) : null,
            leadId: str(b, 'leadId') ?? null,
            refs: [],
          },
          user.id,
        );
      }),
    );
    return this.team(id);
  }

  async updateTeam(user: AuthUser, lens: Lens, id: string, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const before = await this.team(id);
    const changes: Array<[string, string, unknown]> = [];
    if (has(b, 'name') && b.name !== before.name) changes.push(['name', 'name', str(b, 'name', true)]);
    if (has(b, 'parentId') && (b.parentId ?? null) !== before.parentId)
      changes.push(['parentId', 'parent_id', b.parentId ?? null]);
    if (has(b, 'leadId') && (b.leadId ?? null) !== before.leadId)
      changes.push(['leadId', 'lead_id', b.leadId ?? null]);
    if (has(b, 'absenceAlertPercent') && (b.absenceAlertPercent ?? null) !== before.absenceAlertPercent)
      changes.push(['absenceAlertPercent', 'absence_alert_percent', b.absenceAlertPercent ?? null]);
    await this.clash(() =>
      this.db.tx(async (tx) => {
        await this.checkTeamRefs(tx, id, b);
        if (changes.length === 0) return;
        const sets = changes.map(([, column], i) => `${column} = $${i + 2}`).join(', ');
        await tx.query(`UPDATE teams SET ${sets} WHERE id = $1`, [id, ...changes.map((c) => c[2])]);
        await this.outbox.add(
          tx,
          'app.tunako.people.team.updated',
          this.urns.team(id),
          { teamUrn: this.urns.team(id), changed: changes.map((c) => c[0]), refs: [] },
          user.id,
        );
      }),
    );
    return this.team(id);
  }

  async deleteTeam(user: AuthUser, lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    await this.team(id);
    await this.db.tx(async (tx) => {
      const members = await tx.query('SELECT 1 FROM employee_teams WHERE team_id = $1 LIMIT 1', [id]);
      const subs = await tx.query('SELECT 1 FROM teams WHERE parent_id = $1 LIMIT 1', [id]);
      if (members.rowCount || subs.rowCount)
        throw new ConflictException('the team still has members or sub-teams');
      await tx.query('DELETE FROM teams WHERE id = $1', [id]);
      await this.outbox.addDeleted(tx, this.urns.team(id), user.id);
    });
  }

  async members(lens: Lens, id: string): Promise<Employee[]> {
    await this.team(id);
    const rows = await this.employees.rows({ teamUrn: this.urns.team(id) }, lens);
    return this.views.many(rows, lens);
  }

  // ---- sites ----

  siteJson = (s: SiteRow) => ({ id: s.id, name: s.name, country: s.country, timeZone: s.time_zone });

  async sites() {
    const { rows } = await this.db.query<SiteRow>('SELECT * FROM sites ORDER BY lower(name)');
    return rows.map(this.siteJson);
  }

  private siteBody(raw: unknown) {
    const b = asBody(raw);
    const timeZone = str(b, 'timeZone', true) as string;
    try {
      new Intl.DateTimeFormat('en', { timeZone });
    } catch {
      bad('timeZone is not a time zone');
    }
    const country = str(b, 'country', true) as string;
    if (!/^[A-Za-z]{2}$/.test(country)) bad('country is an ISO 3166 alpha-2 code');
    return { name: str(b, 'name', true) as string, country: country.toUpperCase(), timeZone };
  }

  async createSite(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const s = this.siteBody(raw);
    const id = newId();
    await this.db.query('INSERT INTO sites (id, name, country, time_zone) VALUES ($1, $2, $3, $4)', [
      id,
      s.name,
      s.country,
      s.timeZone,
    ]);
    return { id, ...s };
  }

  async updateSite(lens: Lens, id: string, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const s = this.siteBody(raw);
    const { rows } = await this.db.query<SiteRow>(
      'UPDATE sites SET name = $2, country = $3, time_zone = $4 WHERE id = $1 RETURNING *',
      [UUID.test(id) ? id : null, s.name, s.country, s.timeZone],
    );
    if (!rows[0]) throw new NotFoundException('unknown site');
    return this.siteJson(rows[0]);
  }

  async deleteSite(lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    if (!UUID.test(id)) throw new NotFoundException('unknown site');
    const used = await this.db.query('SELECT 1 FROM employees WHERE site_id = $1 LIMIT 1', [id]);
    if (used.rowCount) throw new ConflictException('employees are attached to this site');
    await this.db.query('DELETE FROM sites WHERE id = $1', [id]);
  }

  // ---- job templates ----

  templateJson = (t: TemplateRowShape) => ({
    id: t.id,
    name: t.name,
    tasks: t.tasks,
    software: t.software,
    computerProfile: t.computer_profile,
    vaults: t.vaults,
    groupIds: t.group_ids,
  });

  private templateBody(raw: unknown) {
    const b = asBody(raw);
    const tasks = Array.isArray(b.tasks) ? b.tasks : b.tasks === undefined ? [] : bad('tasks must be a list');
    const clean = (tasks as unknown[]).map((t) => {
      const o = asBody(t);
      return {
        title: str(o, 'title', true) as string,
        assignee: oneOf(o, 'assignee', ['manager', 'it', 'hr', 'employee'] as const, true) as string,
        dueOffsetDays: Number.isInteger(o.dueOffsetDays)
          ? (o.dueOffsetDays as number)
          : bad('dueOffsetDays must be an integer'),
      };
    });
    const profile =
      b.computerProfile === null
        ? null
        : (oneOf(b, 'computerProfile', ['windows', 'macos', 'linux'] as const) ?? null);
    return [
      str(b, 'name', true),
      JSON.stringify(clean),
      JSON.stringify(strings(b, 'software') ?? []),
      profile,
      JSON.stringify(strings(b, 'vaults') ?? []),
      JSON.stringify(strings(b, 'groupIds') ?? []),
    ];
  }

  async templates() {
    const { rows } = await this.db.query<TemplateRowShape>(
      'SELECT * FROM job_templates ORDER BY lower(name)',
    );
    return rows.map(this.templateJson);
  }

  async createTemplate(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const id = newId();
    const { rows } = await this.db.query<TemplateRowShape>(
      'INSERT INTO job_templates (id, name, tasks, software, computer_profile, vaults, group_ids) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
      [id, ...this.templateBody(raw)],
    );
    return this.templateJson(rows[0]);
  }

  async updateTemplate(lens: Lens, id: string, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const { rows } = await this.db.query<TemplateRowShape>(
      'UPDATE job_templates SET name = $2, tasks = $3, software = $4, computer_profile = $5, vaults = $6, group_ids = $7 WHERE id = $1 RETURNING *',
      [UUID.test(id) ? id : null, ...this.templateBody(raw)],
    );
    if (!rows[0]) throw new NotFoundException('unknown template');
    return this.templateJson(rows[0]);
  }

  async deleteTemplate(lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    if (UUID.test(id)) await this.db.query('DELETE FROM job_templates WHERE id = $1', [id]);
  }

  // ---- the org chart ----

  /** People under their manager, or teams with their members, always current employees only. */
  async orgChart(lens: Lens, by: string, root?: string, depth?: number) {
    const rows = await this.employees.rows({ status: 'current' }, lens);
    const people = new Map(rows.map((r) => [r.id, r]));
    if (by === 'team') return this.teamChart(lens, rows, root, depth);
    if (root && !people.has(root)) throw new NotFoundException('unknown root');
    const children = new Map<string | null, string[]>();
    for (const r of rows) {
      const parent = r.manager_id && people.has(r.manager_id) ? r.manager_id : null;
      children.set(parent, [...(children.get(parent) ?? []), r.id]);
    }
    const build = async (id: string, level: number): Promise<unknown> => ({
      employee: (await this.views.shape(people.get(id) as never, lens)).employee,
      reports:
        depth && level >= depth
          ? []
          : await Promise.all((children.get(id) ?? []).map((c) => build(c, level + 1))),
    });
    return Promise.all((root ? [root] : (children.get(null) ?? [])).map((id) => build(id, 1)));
  }

  private async teamChart(
    lens: Lens,
    rows: Awaited<ReturnType<EmployeesService['rows']>>,
    root?: string,
    depth?: number,
  ) {
    const teams = await this.teams();
    if (root && !teams.some((t) => t.id === root)) throw new NotFoundException('unknown root');
    const byParent = new Map<string | null, typeof teams>();
    for (const t of teams) byParent.set(t.parentId, [...(byParent.get(t.parentId) ?? []), t]);
    const build = async (t: (typeof teams)[number], level: number): Promise<unknown> => ({
      team: t,
      members: await this.views.many(
        rows.filter((r) => r.team_ids.includes(t.id)),
        lens,
      ),
      reports:
        depth && level >= depth
          ? []
          : await Promise.all((byParent.get(t.id) ?? []).map((c) => build(c, level + 1))),
    });
    const roots = root ? teams.filter((t) => t.id === root) : (byParent.get(null) ?? []);
    return Promise.all(roots.map((t) => build(t, 1)));
  }
}
