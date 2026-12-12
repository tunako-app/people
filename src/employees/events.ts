import type { EventData } from '@tunako/contracts';
import type { Urns } from '../urns';
import type { EmployeeRow } from './model';

type Joined = EventData<'app.tunako.people.employee.joined'>;
type Left = EventData<'app.tunako.people.employee.left'>;

export interface TemplateRow {
  computer_profile: 'windows' | 'macos' | 'linux' | null;
  software: string[];
  vaults: string[];
  group_ids: string[];
}

/** What an arrival tells the other apps. The same data is published again, with a new event id, on a retry. */
export function joinedData(urns: Urns, e: EmployeeRow, template: TemplateRow | null): Joined {
  const teamUrns = e.team_ids.map(urns.team);
  return {
    employeeUrn: urns.employee(e.id),
    userId: e.user_id,
    name: e.name,
    jobTitle: e.job_title,
    teamUrn: teamUrns[0] ?? null,
    teamUrns,
    managerId: e.manager_id,
    startDate: e.start_date,
    email: e.email,
    type: e.type,
    endDate: e.end_date,
    sponsorId: e.sponsor_id,
    template: template
      ? {
          computerProfile: template.computer_profile,
          software: template.software,
          vaults: template.vaults,
          groupIds: template.group_ids,
        }
      : null,
    refs: [],
  };
}

export function leftData(
  urns: Urns,
  e: EmployeeRow,
  endsAt: Date,
  immediate: boolean,
  successors: Record<string, string>,
): Left {
  return {
    employeeUrn: urns.employee(e.id),
    userId: e.user_id,
    endDate: e.end_date ?? endsAt.toISOString().slice(0, 10),
    endsAt: endsAt.toISOString(),
    immediate,
    teamUrns: e.team_ids.map(urns.team),
    successors,
    refs: [],
  };
}
