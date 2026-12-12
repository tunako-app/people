import { Inject, Injectable } from '@nestjs/common';
import { Db, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { type Lens, SECTIONS, type Section } from '../access';
import { Urns } from '../urns';
import type { EmployeeRow } from './model';

/** The JSON of an employee: identity always, then only the sections the caller may see. */
export type Employee = Record<string, unknown> & { id: string; urn: string; name: string; status: string };

export interface Shaped {
  employee: Employee;
  /** The sections of somebody else's record that went out, for the access log. */
  sections: Section[];
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

@Injectable()
export class EmployeeViews {
  constructor(
    private readonly urns: Urns,
    private readonly db: Db,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  private photoUrl(e: EmployeeRow): string | null {
    return e.has_photo ? `${this.cfg.appUrls.people}/api/employees/${e.id}/photo?v=${e.photo_version}` : null;
  }

  private identity(e: EmployeeRow): Employee {
    return {
      id: e.id,
      urn: this.urns.employee(e.id),
      status: e.status,
      userId: e.user_id,
      // What ID last reported for the account (null: none yet). Not in the contract yet, see the README.
      accountStatus: e.account_status,
      name: e.name,
      photoUrl: this.photoUrl(e),
    };
  }

  private sectionFields(e: EmployeeRow, section: Section): Record<string, unknown> {
    switch (section) {
      case 'contact':
        return { email: e.email, phone: e.phone };
      case 'job': {
        const teamUrns = e.team_ids.map((id) => this.urns.team(id));
        return {
          jobTitle: e.job_title,
          type: e.type,
          teamUrn: teamUrns[0] ?? null,
          teamUrns,
          managerId: e.manager_id,
          siteId: e.site_id,
          needsComputer: e.needs_computer,
          sponsorId: e.sponsor_id,
          jobTemplateId: e.job_template_id,
        };
      }
      case 'contract':
        return {
          contractType: e.contract_type,
          startDate: e.start_date,
          probationEndDate: e.probation_end_date,
          endDate: e.end_date,
          probation: e.probation,
          contractDocument: { signRequestUrn: null, fileUrn: null, signedAt: null, ...e.contract_document },
          welcomeFolderUrn: e.welcome_folder_urn,
          equipment: { status: e.equipment_status, returnedAt: iso(e.equipment_returned_at) },
          departureClosedAt: iso(e.departure_closed_at),
        };
      case 'emergency':
        return { emergencyContact: e.emergency_contact };
      case 'personal':
        return { personalAddress: e.personal_address };
    }
  }

  async shape(e: EmployeeRow, lens: Lens): Promise<Shaped> {
    const employee = this.identity(e);
    const sections: Section[] = [];
    for (const section of SECTIONS) {
      if (!(await lens.sees(e, section))) continue;
      Object.assign(employee, this.sectionFields(e, section));
      sections.push(section);
    }
    // The HR folder is for hr alone, whatever the section levels say.
    if (await lens.hrOrAdmin()) employee.hrFolderUrn = e.hr_folder_urn;
    const own = e.user_id !== null && e.user_id === lens.userId;
    return { employee, sections: own ? [] : sections };
  }

  async many(rows: EmployeeRow[], lens: Lens): Promise<Employee[]> {
    return Promise.all(rows.map(async (r) => (await this.shape(r, lens)).employee));
  }

  /** One row per section read, for the DPO. Reading your own record is not logged. */
  async logView(actorId: string, employeeId: string, sections: Section[]): Promise<void> {
    await this.log(actorId, employeeId, sections, 'view');
  }

  async log(
    actorId: string,
    employeeId: string | null,
    sections: Array<Section | 'identity' | 'leave' | 'balance' | 'list'>,
    action: 'view' | 'edit' | 'export',
  ): Promise<void> {
    for (const section of sections) {
      await this.db.query(
        'INSERT INTO access_log (actor_id, employee_id, section, action) VALUES ($1, $2, $3, $4)',
        [actorId, employeeId, section, action],
      );
    }
  }
}
