import { ForbiddenException, Injectable } from '@nestjs/common';
import { Db, Fga } from '@tunako/nest';
import { Access, DEFAULT_VISIBILITY, type Lens, type Visibility } from '../access';
import { Effects } from '../effects';
import { requireHr } from '../employees/employees.service';
import { asBody, bad, strings } from '../util';

const ROLES = ['hr', 'dpo', 'director'] as const;
const LEVELS = ['all', 'manager', 'hr', 'self'];

@Injectable()
export class SettingsService {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    private readonly access: Access,
  ) {}

  async roles(): Promise<Record<(typeof ROLES)[number], string[]>> {
    const { rows } = await this.db.query<{ role: (typeof ROLES)[number]; user_id: string }>(
      'SELECT role, user_id FROM role_assignments ORDER BY user_id',
    );
    const out: Record<string, string[]> = { hr: [], dpo: [], director: [] };
    for (const r of rows) out[r.role].push(r.user_id);
    return out as Record<(typeof ROLES)[number], string[]>;
  }

  async getRoles(lens: Lens) {
    requireHr(await lens.hrOrAdmin());
    return this.roles();
  }

  /** Rewrites the hr, dpo and director tuples of the organization. Once a director is named, there is always one. */
  async setRoles(lens: Lens, raw: unknown) {
    if (!(await lens.admin())) throw new ForbiddenException('admin only');
    const b = asBody(raw);
    const current = await this.roles();
    const next = Object.fromEntries(
      ROLES.map((r) => [r, [...new Set(strings(b, r) ?? bad(`${r} is required`))]]),
    ) as Record<(typeof ROLES)[number], string[]>;
    if (current.director.length > 0 && next.director.length === 0)
      bad('the director list cannot be emptied once set');
    for (const user of new Set(ROLES.flatMap((r) => next[r]))) {
      // The user directory is ID's: a user that is not a member of the organization is unknown here.
      if (!(await this.fga.check(`user:${user}`, 'member', this.access.org))) bad(`unknown user ${user}`);
    }
    const effects = new Effects();
    await this.db.tx(async (tx) => {
      for (const role of ROLES) {
        effects.remove.push(
          ...this.access.roleTuples(
            role,
            current[role].filter((u) => !next[role].includes(u)),
          ),
        );
        effects.write.push(...this.access.roleTuples(role, next[role]));
        await tx.query('DELETE FROM role_assignments WHERE role = $1', [role]);
        for (const user of next[role])
          await tx.query('INSERT INTO role_assignments (role, user_id) VALUES ($1, $2)', [role, user]);
      }
    });
    await effects.apply(this.access);
    return this.roles();
  }

  visibility(): Promise<Visibility> {
    return this.access.visibility();
  }

  async setVisibility(lens: Lens, raw: unknown) {
    requireHr(await lens.hrOrAdmin());
    const b = asBody(raw);
    const out = { ...DEFAULT_VISIBILITY };
    for (const section of Object.keys(DEFAULT_VISIBILITY) as Array<keyof Visibility>) {
      const v = b[section];
      const allowed = section === 'personal' ? ['hr', 'self'] : LEVELS;
      if (typeof v !== 'string' || !allowed.includes(v))
        bad(`${section} must be one of ${allowed.join(', ')}`);
      out[section] = v as Visibility[typeof section];
    }
    await this.db.query(
      "INSERT INTO settings (key, value) VALUES ('visibility', $1) ON CONFLICT (key) DO UPDATE SET value = $1",
      [JSON.stringify(out)],
    );
    return out;
  }

  // ---- the access log ----

  async accessLog(lens: Lens, q: Record<string, string | undefined>) {
    if (!(await lens.dpo()) && !(await lens.admin())) throw new ForbiddenException('dpo or admin only');
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    if (q.employeeId) where.push(`employee_id::text = ${p(q.employeeId)}`);
    if (q.actorId) where.push(`actor_id = ${p(q.actorId)}`);
    if (q.from) where.push(`at >= ${p(q.from)}`);
    if (q.to) where.push(`at <= ${p(q.to)}`);
    if (q.cursor) where.push(`id < ${p(Number(q.cursor) || 0)}`);
    const { rows } = await this.db.query<{
      id: string;
      at: Date;
      actor_id: string;
      employee_id: string | null;
      section: string;
      action: string;
    }>(
      `SELECT * FROM access_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${limit + 1}`,
      params,
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        at: r.at.toISOString(),
        actorId: r.actor_id,
        employeeId: r.employee_id,
        section: r.section,
        action: r.action,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }
}
