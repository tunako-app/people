import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { type AuthUser, Db } from '@tunako/nest';
import type { Lens } from '../access';
import { Clock } from '../clock';
import { DirectoryService } from '../directory/directory.service';
import { EmployeesService, requireHr } from '../employees/employees.service';
import { EMPLOYEE_SELECT, type EmployeeRow, findEmployee, TYPES, UUID } from '../employees/model';
import { Urns } from '../urns';
import { asBody, bad, isDay, newId } from '../util';
import { CSV_EXAMPLE, CSV_HEADER, csvLine, csvToRecords } from './csv';

interface Rec {
  sourceId?: string;
  name: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  type?: string;
  teamNames?: string[];
  managerEmail?: string;
  siteName?: string;
  startDate?: string;
  endDate?: string;
}

export interface Row {
  index: number;
  action: 'create' | 'update' | 'skip' | 'error';
  employeeId: string | null;
  candidates: string[];
  errors: string[];
}

const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Records first, then accounts. A record is matched to an employee by the source id People remembers, then by
 * work email, then by exact name; two employees on one name, or a name whose email differs, is left to a person
 * (`reconcile`). Applying creates or updates the records and validates the new ones: the accounts follow from
 * the `joined` events. Running it again finds the same people by source id and changes nothing.
 */
@Injectable()
export class ImportsService {
  constructor(
    private readonly db: Db,
    private readonly employees: EmployeesService,
    private readonly directory: DirectoryService,
    private readonly clock: Clock,
    private readonly urns: Urns,
  ) {}

  csvTemplate(): string {
    return `${csvLine(CSV_HEADER)}\n${csvLine(CSV_EXAMPLE)}\n`;
  }

  // ---- reading the request ----

  recordsOf(_source: string, body: unknown, csvText?: string): { source: 'csv' | 'entra'; records: Rec[] } {
    if (csvText !== undefined) {
      try {
        return { source: 'csv', records: csvToRecords(csvText) as unknown as Rec[] };
      } catch (err) {
        throw new BadRequestException((err as Error).message);
      }
    }
    const b = asBody(body);
    if (b.source !== 'csv' && b.source !== 'entra') bad('source must be csv or entra');
    if (!Array.isArray(b.records)) bad('records must be a list');
    const records = (b.records as unknown[]).map((r) => {
      const o = asBody(r);
      if (typeof o.name !== 'string' || !o.name.trim()) bad('every record needs a name');
      return o as unknown as Rec;
    });
    return { source: b.source as 'csv' | 'entra', records };
  }

  // ---- the preview ----

  private async lookups() {
    const { rows: emps } = await this.db.query<EmployeeRow>(EMPLOYEE_SELECT);
    const { rows: teams } = await this.db.query<{ id: string; name: string }>('SELECT id, name FROM teams');
    const { rows: sites } = await this.db.query<{ id: string; name: string }>('SELECT id, name FROM sites');
    return { emps, teams, sites };
  }

  private matches(rec: Rec, emps: EmployeeRow[]): { id: string | null; candidates: string[] } {
    const bySource = rec.sourceId ? emps.find((e) => e.source_id === rec.sourceId) : undefined;
    if (bySource) return { id: bySource.id, candidates: [] };
    const byEmail = rec.email ? emps.filter((e) => e.email === rec.email?.toLowerCase()) : [];
    if (byEmail.length === 1) return { id: byEmail[0].id, candidates: [] };
    if (byEmail.length > 1) return { id: null, candidates: byEmail.map((e) => e.id) };
    const byName = emps.filter((e) => norm(e.name) === norm(rec.name));
    if (byName.length === 0) return { id: null, candidates: [] };
    const sameEmail =
      byName.length === 1 && (!rec.email || !byName[0].email || byName[0].email === rec.email.toLowerCase());
    return sameEmail
      ? { id: byName[0].id, candidates: [] }
      : { id: null, candidates: byName.map((e) => e.id) };
  }

  private validate(rec: Rec): string[] {
    const errors: string[] = [];
    if (rec.type && !(TYPES as readonly string[]).includes(rec.type)) errors.push(`unknown type ${rec.type}`);
    for (const k of ['startDate', 'endDate'] as const)
      if (rec[k] && !isDay(rec[k] as string)) errors.push(`${k} is not a date`);
    if (rec.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rec.email)) errors.push('email is not an address');
    return errors;
  }

  /** What an import would change on a matched employee, as the body of an update. */
  private diff(rec: Rec, e: EmployeeRow, ctx: Awaited<ReturnType<ImportsService['lookups']>>) {
    const patch: Record<string, unknown> = {};
    const errors: string[] = [];
    if (norm(rec.name) !== norm(e.name)) patch.name = rec.name.trim();
    if (rec.email && rec.email.toLowerCase() !== e.email) patch.email = rec.email.toLowerCase();
    if (rec.phone && rec.phone !== e.phone) patch.phone = rec.phone;
    if (rec.jobTitle && rec.jobTitle !== e.job_title) patch.jobTitle = rec.jobTitle;
    if (rec.type && rec.type !== e.type) patch.type = rec.type;
    if (rec.startDate && rec.startDate !== e.start_date) patch.startDate = rec.startDate;
    if (rec.endDate && rec.endDate !== e.end_date) patch.endDate = rec.endDate;
    if (rec.teamNames?.length) {
      const ids = rec.teamNames.map((n) => ctx.teams.find((t) => norm(t.name) === norm(n))?.id ?? null);
      if (ids.some((i) => i === null) || JSON.stringify(ids) !== JSON.stringify(e.team_ids))
        patch.teamNames = rec.teamNames;
    }
    if (rec.managerEmail) {
      const boss = ctx.emps.find((m) => m.email === rec.managerEmail?.toLowerCase());
      if (!boss) errors.push(`no employee has the manager email ${rec.managerEmail}`);
      else if (boss.id !== e.manager_id && boss.id !== e.id) patch.managerId = boss.id;
    }
    if (rec.siteName) {
      const site = ctx.sites.find((s) => norm(s.name) === norm(rec.siteName as string));
      if (!site) errors.push(`unknown site ${rec.siteName}`);
      else if (site.id !== e.site_id) patch.siteId = site.id;
    }
    if (rec.sourceId && !e.source_id) patch.sourceId = rec.sourceId;
    return { patch, errors };
  }

  private createErrors(
    rec: Rec,
    ctx: Awaited<ReturnType<ImportsService['lookups']>>,
    emails: Set<string>,
  ): string[] {
    const errors: string[] = [];
    if (!rec.email) errors.push('a new record needs a work email');
    if (!rec.teamNames?.length) errors.push('a new record needs a team');
    if (!rec.jobTitle) errors.push('a new record needs a job title');
    if (['intern', 'contractor', 'guest'].includes(rec.type ?? '') && !rec.endDate)
      errors.push(`a ${rec.type} needs an end date`);
    if (rec.type === 'guest') errors.push('a guest needs a sponsor: create it by hand');
    if (rec.siteName && !ctx.sites.some((s) => norm(s.name) === norm(rec.siteName as string)))
      errors.push(`unknown site ${rec.siteName}`);
    if (
      rec.managerEmail &&
      !ctx.emps.some((m) => m.email === rec.managerEmail?.toLowerCase()) &&
      !emails.has(rec.managerEmail.toLowerCase())
    ) {
      errors.push(`no employee has the manager email ${rec.managerEmail}`);
    }
    return errors;
  }

  private row(
    rec: Rec,
    index: number,
    ctx: Awaited<ReturnType<ImportsService['lookups']>>,
    emails: Set<string>,
    forced?: string | null,
  ): Row {
    const errors = this.validate(rec);
    const found = forced === undefined ? this.matches(rec, ctx.emps) : { id: forced, candidates: [] };
    if (errors.length === 0 && found.id === null && found.candidates.length > 0) {
      return {
        index,
        action: 'error',
        employeeId: null,
        candidates: found.candidates,
        errors: ['several records could match: choose one'],
      };
    }
    if (errors.length === 0 && found.id) {
      const e = ctx.emps.find((x) => x.id === found.id) as EmployeeRow;
      if (e.status === 'left') return { index, action: 'skip', employeeId: e.id, candidates: [], errors: [] };
      const d = this.diff(rec, e, ctx);
      errors.push(...d.errors);
      if (errors.length === 0)
        return {
          index,
          action: Object.keys(d.patch).length ? 'update' : 'skip',
          employeeId: e.id,
          candidates: [],
          errors: [],
        };
    } else if (errors.length === 0) errors.push(...this.createErrors(rec, ctx, emails));
    return {
      index,
      action: errors.length ? 'error' : 'create',
      employeeId: found.id,
      candidates: [],
      errors,
    };
  }

  private counts(rows: Row[]) {
    const c = { create: 0, update: 0, skip: 0, error: 0 };
    for (const r of rows) c[r.action]++;
    return c;
  }

  private json(r: { id: string; source: string; status: string; rows: Row[]; report: unknown }) {
    return {
      id: r.id,
      source: r.source,
      status: r.status,
      counts: this.counts(r.rows),
      rows: r.rows,
      report: r.report ?? null,
    };
  }

  async preview(user: AuthUser, lens: Lens, source: 'csv' | 'entra', records: Rec[]) {
    requireHr(await lens.hrOrAdmin());
    const ctx = await this.lookups();
    const emails = new Set(records.map((r) => r.email?.toLowerCase()).filter((e): e is string => !!e));
    const seen = new Set<string>();
    const rows = records.map((rec, i) => {
      const key = rec.sourceId ?? rec.email?.toLowerCase() ?? '';
      const row = this.row(rec, i, ctx, emails);
      if (key && seen.has(key))
        return {
          ...row,
          action: 'error' as const,
          errors: [...row.errors, 'the same person is twice in the list'],
        };
      if (key) seen.add(key);
      return row;
    });
    const id = newId();
    await this.db.query(
      'INSERT INTO imports (id, source, records, rows, created_by) VALUES ($1, $2, $3, $4, $5)',
      [id, source, JSON.stringify(records), JSON.stringify(rows), user.id],
    );
    return this.get(lens, id);
  }

  private async load(id: string) {
    const { rows } = await this.db.query<{
      id: string;
      source: string;
      status: string;
      records: Rec[];
      rows: Row[];
      report: unknown;
    }>('SELECT * FROM imports WHERE id = $1', [UUID.test(id) ? id : null]);
    if (!rows[0]) throw new NotFoundException('unknown import');
    return rows[0];
  }

  async get(lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    return this.json(await this.load(id));
  }

  async reconcile(lens: Lens, id: string, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const imp = await this.load(id);
    if (imp.status === 'applied') throw new ConflictException('already applied');
    const b = asBody(raw);
    if (!Array.isArray(b.decisions)) bad('decisions must be a list');
    const ctx = await this.lookups();
    const emails = new Set(imp.records.map((r) => r.email?.toLowerCase()).filter((e): e is string => !!e));
    const rows = [...imp.rows];
    for (const d of b.decisions as unknown[]) {
      const o = asBody(d);
      const index = o.index;
      const target = o.employeeId;
      if (!Number.isInteger(index) || !rows[index as number]) bad('unknown row index');
      if (target !== null && (typeof target !== 'string' || !ctx.emps.some((e) => e.id === target)))
        bad('unknown employeeId');
      rows[index as number] = this.row(
        imp.records[index as number],
        index as number,
        ctx,
        emails,
        target as string | null,
      );
    }
    await this.db.query('UPDATE imports SET rows = $2 WHERE id = $1', [id, JSON.stringify(rows)]);
    return this.json({ ...imp, rows });
  }

  // ---- applying ----

  private async ensureTeams(user: AuthUser, lens: Lens, names: string[]): Promise<string[]> {
    const urns: string[] = [];
    for (const name of names) {
      const { rows } = await this.db.query<{ id: string }>(
        'SELECT id FROM teams WHERE lower(name) = lower($1) ORDER BY parent_id NULLS FIRST LIMIT 1',
        [name],
      );
      const id = rows[0]?.id ?? (await this.directory.createTeam(user, lens, { name })).id;
      urns.push(this.urns.team(id));
    }
    return urns;
  }

  async apply(user: AuthUser, lens: Lens, id: string) {
    requireHr(await lens.hrOrAdmin());
    const imp = await this.load(id);
    if (imp.status === 'applied') throw new ConflictException('already applied');
    const report = {
      created: 0,
      updated: 0,
      skipped: 0,
      failed: [] as Array<{ index: number; message: string }>,
      accountsPending: 0,
    };
    const ctx = await this.lookups();
    const createdIds: string[] = [];
    const todo = imp.rows.filter((r) => r.action === 'create');
    // A new person whose manager is also new waits for the manager's record.
    const waiting = new Set(todo.map((r) => r.index));
    while (waiting.size) {
      const ready = [...waiting].filter((i) => {
        const m = imp.records[i].managerEmail?.toLowerCase();
        return (
          !m ||
          ctx.emps.some((e) => e.email === m) ||
          ![...waiting].some((j) => j !== i && imp.records[j].email?.toLowerCase() === m)
        );
      });
      for (const i of ready.length ? ready : [...waiting]) {
        waiting.delete(i);
        try {
          const emp = await this.createOne(user, lens, imp.records[i], ctx);
          createdIds.push(emp.id as string);
          ctx.emps.push((await findEmployee(this.db, emp.id as string)) as EmployeeRow);
          report.created++;
        } catch (err) {
          report.failed.push({ index: i, message: messageOf(err) });
        }
      }
    }
    for (const row of imp.rows) {
      if (row.action === 'skip') report.skipped++;
      if (row.action === 'error') report.failed.push({ index: row.index, message: row.errors.join('; ') });
      if (row.action !== 'update' || !row.employeeId) continue;
      try {
        await this.updateOne(user, lens, row.employeeId, imp.records[row.index], ctx);
        report.updated++;
      } catch (err) {
        report.failed.push({ index: row.index, message: messageOf(err) });
      }
    }
    for (const eid of createdIds) {
      try {
        const v = await this.employees.validate(user, lens, eid);
        if (!v.userId) report.accountsPending++;
      } catch (err) {
        report.failed.push({ index: -1, message: `validating ${eid}: ${messageOf(err)}` });
      }
    }
    report.failed.sort((a, b) => a.index - b.index);
    await this.db.query("UPDATE imports SET status = 'applied', report = $2 WHERE id = $1", [
      id,
      JSON.stringify(report),
    ]);
    return this.get(lens, id);
  }

  private async createOne(
    user: AuthUser,
    lens: Lens,
    rec: Rec,
    ctx: Awaited<ReturnType<ImportsService['lookups']>>,
  ) {
    const boss = rec.managerEmail
      ? ctx.emps.find((e) => e.email === rec.managerEmail?.toLowerCase())
      : undefined;
    const site = rec.siteName
      ? ctx.sites.find((s) => norm(s.name) === norm(rec.siteName as string))
      : undefined;
    const emp = await this.employees.create(user, lens, {
      name: rec.name.trim(),
      email: rec.email?.toLowerCase(),
      phone: rec.phone,
      jobTitle: rec.jobTitle,
      type: rec.type ?? 'employee',
      teamUrns: await this.ensureTeams(user, lens, rec.teamNames ?? []),
      managerId: boss?.id,
      siteId: site?.id,
      startDate: rec.startDate ?? this.clock.today(),
      endDate: rec.endDate,
    });
    if (rec.sourceId)
      await this.db.query('UPDATE employees SET source_id = $2 WHERE id = $1', [emp.id, rec.sourceId]);
    return emp;
  }

  private async updateOne(
    user: AuthUser,
    lens: Lens,
    id: string,
    rec: Rec,
    ctx: Awaited<ReturnType<ImportsService['lookups']>>,
  ) {
    const e = (await findEmployee(this.db, id)) as EmployeeRow;
    const { patch } = this.diff(rec, e, ctx);
    const { sourceId, teamNames, ...rest } = patch as { sourceId?: string; teamNames?: string[] } & Record<
      string,
      unknown
    >;
    const body: Record<string, unknown> = { ...rest };
    if (teamNames) body.teamUrns = await this.ensureTeams(user, lens, teamNames);
    if (Object.keys(body).length) await this.employees.update(user, lens, id, body);
    if (sourceId)
      await this.db.query('UPDATE employees SET source_id = $2 WHERE id = $1 AND source_id IS NULL', [
        id,
        sourceId,
      ]);
  }
}

const messageOf = (err: unknown): string => {
  const r = (err as { response?: { message?: unknown } }).response?.message;
  return typeof r === 'string' ? r : Array.isArray(r) ? r.join('; ') : (err as Error).message;
};
