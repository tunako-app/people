import type { Queryable } from '../util';

export type EmployeeStatus = 'draft' | 'validated' | 'active' | 'left';
export type EmployeeType = 'employee' | 'intern' | 'contractor' | 'guest';
export const TYPES = ['employee', 'intern', 'contractor', 'guest'] as const;
/** Types that must have an end date (their account expires on it). */
export const ENDS = new Set<string>(['intern', 'contractor', 'guest']);

export interface EmployeeRow {
  id: string;
  user_id: string | null;
  account_status: 'planned' | 'active' | null;
  status: EmployeeStatus;
  name: string;
  email: string | null;
  phone: string | null;
  job_title: string;
  type: EmployeeType;
  manager_id: string | null;
  site_id: string | null;
  contract_type: string | null;
  start_date: string;
  probation_end_date: string | null;
  end_date: string | null;
  ends_at: Date | null;
  departure_reason: string | null;
  departure_immediate: boolean;
  departure_successors: Record<string, string>;
  emergency_contact: { name: string; phone: string; relationship?: string } | null;
  personal_address: string | null;
  needs_computer: boolean;
  sponsor_id: string | null;
  job_template_id: string | null;
  probation: {
    status: string;
    decidedBy?: string | null;
    decidedAt?: string | null;
    comment?: string | null;
  } | null;
  contract_document: {
    status: string;
    fileUrn?: string | null;
    signRequestUrn?: string | null;
    signedAt?: string | null;
  };
  welcome_folder_urn: string | null;
  hr_folder_urn: string | null;
  equipment_status: 'none' | 'assigned' | 'returned';
  equipment_returned_at: Date | null;
  departure_closed_at: Date | null;
  photo_version: number;
  has_photo: boolean;
  source_id: string | null;
  team_ids: string[];
}

// Every column but the photo bytes, plus the team ids in order (the primary team first).
export const EMPLOYEE_SELECT = `
  SELECT e.id, e.user_id, e.account_status, e.status, e.name, e.email, e.phone, e.job_title, e.type, e.manager_id, e.site_id,
    e.contract_type, e.start_date, e.probation_end_date, e.end_date, e.ends_at, e.departure_reason,
    e.departure_immediate, e.departure_successors, e.emergency_contact, e.personal_address, e.needs_computer, e.sponsor_id,
    e.job_template_id, e.probation, e.contract_document, e.welcome_folder_urn, e.hr_folder_urn,
    e.equipment_status, e.equipment_returned_at, e.departure_closed_at, e.photo_version,
    (e.photo IS NOT NULL) AS has_photo, e.source_id,
    COALESCE((SELECT array_agg(t.team_id::text ORDER BY t.position) FROM employee_teams t
              WHERE t.employee_id = e.id), '{}') AS team_ids
  FROM employees e`;

type Q = Queryable;

export async function findEmployee(q: Q, id: string): Promise<EmployeeRow | null> {
  if (!UUID.test(id)) return null;
  const { rows } = await q.query<EmployeeRow>(`${EMPLOYEE_SELECT} WHERE e.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function findEmployees(q: Q, ids: string[]): Promise<EmployeeRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await q.query<EmployeeRow>(`${EMPLOYEE_SELECT} WHERE e.id = ANY($1::uuid[])`, [ids]);
  return rows;
}

export async function findByUserId(q: Q, userId: string): Promise<EmployeeRow | null> {
  const { rows } = await q.query<EmployeeRow>(`${EMPLOYEE_SELECT} WHERE e.user_id = $1`, [userId]);
  return rows[0] ?? null;
}

export async function findByUrn(q: Q, urn: string): Promise<EmployeeRow | null> {
  return findEmployee(q, urn.split(':').slice(-1)[0]);
}

export async function setTeams(q: Q, employeeId: string, teamIds: string[]): Promise<void> {
  await q.query('DELETE FROM employee_teams WHERE employee_id = $1', [employeeId]);
  for (const [position, teamId] of teamIds.entries()) {
    await q.query('INSERT INTO employee_teams (employee_id, team_id, position) VALUES ($1, $2, $3)', [
      employeeId,
      teamId,
      position,
    ]);
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
