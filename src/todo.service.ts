import { Injectable } from '@nestjs/common';
import { type AuthUser, Db } from '@tunako/nest';
import type { Lens } from './access';
import { Clock } from './clock';
import { ENDS } from './employees/model';
import { type Lang, tr } from './i18n';
import { Urns } from './urns';
import { addDays } from './util';

export interface TodoItem {
  urn: string;
  title: string;
  due: string | null;
  actions: Array<{
    id: string;
    label: string;
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    body?: Record<string, unknown>;
    style?: 'primary' | 'neutral' | 'danger';
  }>;
}

const atDay = (d: string | null) => (d ? `${d}T00:00:00.000Z` : null);
const PROBATION_DAYS = 15;
const GUEST_DAYS = 7;
const CHECKLIST_DAYS = 7;

/** What waits for the caller: leave to decide, checklist items, probation reviews, accounts about to expire, notices. */
@Injectable()
export class TodoService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly urns: Urns,
  ) {}

  async list(user: AuthUser, lens: Lens, lang: Lang, limit: number) {
    const items = [
      ...(await this.leave(user, lens, lang)),
      ...(await this.checklist(user, lens)),
      ...(await this.probation(lens, lang)),
      ...(await this.expiring(user, lens, lang)),
      ...(await this.notices(user, lens, lang)),
    ];
    items.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
    return { count: items.length, items: items.slice(0, limit) };
  }

  private async leave(user: AuthUser, lens: Lens, lang: Lang): Promise<TodoItem[]> {
    const hr = await lens.hrOrAdmin();
    const managed = [...(await lens.managedIds())];
    const { rows } = await this.db.query<{
      id: string;
      status: string;
      start_date: string;
      end_date: string;
      name: string;
      user_id: string | null;
    }>(
      `SELECT r.id, r.status, r.start_date, r.end_date, e.name, e.user_id FROM leave_requests r JOIN employees e ON e.id = r.employee_id
       WHERE r.status IN ('pending', 'correction_pending') AND e.user_id IS DISTINCT FROM $1
         AND ((r.status = 'pending' AND r.employee_id = ANY($2::uuid[]))
           OR ($3 AND (r.status = 'correction_pending' OR e.manager_id IS NULL))) ORDER BY r.start_date`,
      [user.id, managed, hr],
    );
    return rows.map((r) => ({
      urn: this.urns.leave(r.id),
      title:
        r.status === 'correction_pending'
          ? tr(lang, 'correction')(r.name)
          : tr(lang, 'approveLeave')(r.name, r.start_date, r.end_date),
      due: atDay(r.start_date),
      actions: [
        {
          id: 'approve',
          label: tr(lang, 'approve'),
          method: 'POST' as const,
          path: `/api/leave-requests/${r.id}/approve`,
          style: 'primary' as const,
        },
        {
          id: 'refuse',
          label: tr(lang, 'refuse'),
          method: 'POST' as const,
          path: `/api/leave-requests/${r.id}/refuse`,
          style: 'danger' as const,
        },
      ],
    }));
  }

  private async checklist(user: AuthUser, lens: Lens): Promise<TodoItem[]> {
    const lang: Lang = 'fr';
    const horizon = addDays(this.clock.today(), CHECKLIST_DAYS);
    const { rows } = await this.db.query<{
      id: string;
      employee_id: string;
      title: string;
      assignee: string;
      assignee_id: string | null;
      due_on: string;
      name: string;
      person: string | null;
    }>(
      `SELECT c.id, c.employee_id, c.title, c.assignee, c.assignee_id, c.due_on, e.name, e.user_id AS person
       FROM checklist_items c JOIN employees e ON e.id = c.employee_id WHERE c.status = 'open' AND c.due_on <= $1 ORDER BY c.due_on`,
      [horizon],
    );
    const hr = await lens.hr();
    const admin = await lens.admin();
    const managed = await lens.managedIds();
    const mine = rows.filter(
      (c) =>
        c.assignee_id === user.id ||
        (c.assignee === 'hr' && hr) ||
        (c.assignee === 'it' && admin) ||
        (c.assignee === 'manager' && managed.has(c.employee_id)) ||
        (c.assignee === 'employee' && c.person === user.id),
    );
    return mine.map((c) => ({
      urn: this.urns.employee(c.employee_id),
      title: `${c.title} (${c.name})`,
      due: atDay(c.due_on),
      actions: [
        {
          id: 'done',
          label: tr(lang, 'done'),
          method: 'PATCH' as const,
          path: `/api/employees/${c.employee_id}/checklist/${c.id}`,
          body: { status: 'done' },
          style: 'primary' as const,
        },
      ],
    }));
  }

  private async probation(lens: Lens, lang: Lang): Promise<TodoItem[]> {
    const hr = await lens.hrOrAdmin();
    const managed = [...(await lens.managedIds())];
    const { rows } = await this.db.query<{ id: string; name: string; probation_end_date: string }>(
      `SELECT id, name, probation_end_date FROM employees
       WHERE status IN ('validated', 'active') AND probation->>'status' IN ('pending', 'extended') AND probation_end_date <= $1
         AND ($2 OR id = ANY($3::uuid[])) ORDER BY probation_end_date`,
      [addDays(this.clock.today(), PROBATION_DAYS), hr, managed],
    );
    return rows.map((r) => ({
      urn: this.urns.employee(r.id),
      title: tr(lang, 'probation')(r.name, r.probation_end_date),
      due: atDay(r.probation_end_date),
      actions: [
        {
          id: 'confirm',
          label: tr(lang, 'confirm'),
          method: 'POST' as const,
          path: `/api/employees/${r.id}/probation`,
          body: { outcome: 'confirmed' },
          style: 'primary' as const,
        },
      ],
    }));
  }

  /** The manager (and a guest's sponsor) is reminded a week before an intern, contractor or guest account expires. */
  private async expiring(user: AuthUser, lens: Lens, lang: Lang): Promise<TodoItem[]> {
    const managed = [...(await lens.managedIds())];
    const today = this.clock.today();
    const { rows } = await this.db.query<{ id: string; name: string; end_date: string }>(
      `SELECT e.id, e.name, e.end_date FROM employees e LEFT JOIN employees s ON s.id = e.sponsor_id
       WHERE e.status IN ('validated', 'active') AND e.type = ANY($1) AND e.end_date BETWEEN $2 AND $3
         AND (e.id = ANY($4::uuid[]) OR s.user_id = $5) ORDER BY e.end_date`,
      [[...ENDS], today, addDays(today, GUEST_DAYS), managed, user.id],
    );
    return rows.map((r) => ({
      urn: this.urns.employee(r.id),
      title: tr(lang, 'guestEnds')(r.name, r.end_date),
      due: atDay(r.end_date),
      actions: [],
    }));
  }

  /** An immediate departure, for a week: the person's teams, the admins and the director. */
  private async notices(user: AuthUser, lens: Lens, lang: Lang): Promise<TodoItem[]> {
    const wide = (await lens.admin()) || (await lens.director());
    const { rows } = await this.db.query<{ employee_id: string; name: string; created_at: Date }>(
      `SELECT n.employee_id, e.name, n.created_at FROM notices n JOIN employees e ON e.id = n.employee_id
       WHERE n.expires_at > now() AND ($1 OR EXISTS (
         SELECT 1 FROM employee_teams m JOIN employees me ON me.id = m.employee_id
         WHERE me.user_id = $2 AND n.team_ids ? m.team_id::text)) ORDER BY n.created_at DESC`,
      [wide, user.id],
    );
    return rows.map((r) => ({
      urn: this.urns.employee(r.employee_id),
      title: tr(lang, 'immediateDeparture')(r.name),
      due: r.created_at.toISOString(),
      actions: [],
    }));
  }
}
