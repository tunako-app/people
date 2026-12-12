import { Inject, Injectable } from '@nestjs/common';
import { parseUrn, urnToUrl } from '@tunako/contracts';
import {
  type AuthUser,
  type Card,
  type CardProvider,
  Db,
  Fga,
  ForbiddenRefError,
  MissingRefError,
  TUNAKO_CONFIG,
  type TunakoConfig,
} from '@tunako/nest';
import { DEFAULT_VISIBILITY, type Visibility } from './access';
import { UUID } from './employees/model';
import { tr } from './i18n';

/**
 * The cards of `people:employee`, `people:team` and `people:leave`. The kit instantiates this class inside its
 * own module, so it only asks for kit providers. OpenFGA answers first: somebody outside the organization
 * learns nothing, not even whether the object exists.
 */
@Injectable()
export class PeopleCards implements CardProvider {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  private url = (urn: string) => urnToUrl(urn, this.cfg.appUrls.people);
  private org = () => `organization:${this.cfg.org}`;

  async describe(urn: string, user: AuthUser): Promise<Card> {
    const p = parseUrn(urn);
    const lang = 'fr';
    if (p?.type === 'employee') return this.employee(urn, p.id, user, lang);
    if (p?.type === 'team') return this.team(urn, p.id, user, lang);
    if (p?.type === 'leave') return this.leave(urn, p.id, user, lang);
    throw new MissingRefError();
  }

  private async mayEnter(user: AuthUser): Promise<void> {
    if (!(await this.fga.check(`user:${user.id}`, 'member', this.org()))) throw new ForbiddenRefError();
  }

  private async employee(urn: string, id: string, user: AuthUser, lang: 'fr'): Promise<Card> {
    await this.mayEnter(user);
    const { rows } = UUID.test(id)
      ? await this.db.query<{ name: string; job_title: string; status: string; user_id: string | null }>(
          'SELECT name, job_title, status, user_id FROM employees WHERE id = $1',
          [id],
        )
      : { rows: [] };
    const e = rows[0];
    if (!e) throw new MissingRefError();
    const who = `user:${user.id}`;
    // A draft is for hr and admin only.
    if (
      e.status === 'draft' &&
      !(await this.fga.check(who, 'hr', this.org())) &&
      !(await this.fga.check(who, 'admin', this.org()))
    ) {
      throw new ForbiddenRefError();
    }
    const subtitle = (await this.seesJob(user.id, id, e.user_id)) ? e.job_title : undefined;
    return {
      urn,
      app: 'people',
      type: 'employee',
      title: e.name,
      subtitle,
      state: e.status,
      url: this.url(urn),
      preview: tr(lang, 'cardEmployee'),
    };
  }

  private async seesJob(userId: string, employeeId: string, person: string | null): Promise<boolean> {
    if (person === userId) return true;
    const { rows } = await this.db.query<{ value: Partial<Visibility> }>(
      "SELECT value FROM settings WHERE key = 'visibility'",
    );
    const level = rows[0]?.value.job ?? DEFAULT_VISIBILITY.job;
    if (level === 'all') return true;
    if (level === 'self') return false;
    const relation = level === 'manager' ? 'manager_viewer' : 'hr_viewer';
    return this.fga.check(`user:${userId}`, relation, `employee:${employeeId}`);
  }

  private async team(urn: string, id: string, user: AuthUser, lang: 'fr'): Promise<Card> {
    await this.mayEnter(user);
    const { rows } = UUID.test(id)
      ? await this.db.query<{ name: string; members: string }>(
          `SELECT t.name, (SELECT count(*) FROM employee_teams m JOIN employees e ON e.id = m.employee_id
             WHERE m.team_id = t.id AND e.status IN ('validated', 'active')) AS members FROM teams t WHERE t.id = $1`,
          [id],
        )
      : { rows: [] };
    if (!rows[0]) throw new MissingRefError();
    return {
      urn,
      app: 'people',
      type: 'team',
      title: rows[0].name,
      subtitle: tr(lang, 'members')(Number(rows[0].members)),
      url: this.url(urn),
      preview: tr(lang, 'cardTeam'),
    };
  }

  /** A leave is seen by the person, their manager and hr: the model's `viewer` of `leave`. */
  private async leave(urn: string, id: string, user: AuthUser, lang: 'fr'): Promise<Card> {
    const who = `user:${user.id}`;
    const allowed =
      (await this.fga.check(who, 'viewer', `leave:${id}`)) ||
      (await this.fga.check(who, 'admin', this.org()));
    if (!allowed) throw new ForbiddenRefError();
    const { rows } = UUID.test(id)
      ? await this.db.query<{ name: string; start_date: string; end_date: string; status: string }>(
          'SELECT e.name, r.start_date, r.end_date, r.status FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1',
          [id],
        )
      : { rows: [] };
    const r = rows[0];
    if (!r) throw new MissingRefError();
    return {
      urn,
      app: 'people',
      type: 'leave',
      title: `${tr(lang, 'cardLeave')} · ${r.name}`,
      subtitle: tr(lang, 'leaveBetween')(r.start_date, r.end_date),
      state: r.status,
      url: this.url(urn),
      preview: tr(lang, 'cardLeave'),
    };
  }
}
