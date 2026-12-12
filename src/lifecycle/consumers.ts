import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { type TunakoEvent } from '@tunako/contracts';
import { Events, Outbox, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Access } from '../access';
import { type EmployeeRow, findByUrn, UUID } from '../employees/model';
import { Urns } from '../urns';
import { newId } from '../util';

export const INBOUND_DURABLE = 'people-inbound';

/**
 * What the other apps tell People: the account of a record, how each app's part of an arrival or departure went
 * (the tracking board), the secrets to renew, the equipment that came back, a privacy request from Home.
 * Every handler runs in the kit's inbox transaction, so a redelivery changes nothing.
 */
@Injectable()
export class InboundConsumers implements OnModuleInit {
  private readonly log = new Logger('InboundConsumers');

  constructor(
    private readonly events: Events,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly urns: Urns,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    const prefix = this.cfg.natsSubjectPrefix;
    await this.events.subscribe({
      durable: INBOUND_DURABLE,
      subjects: [
        'app.tunako.id.user.created',
        'app.tunako.id.user.enabled',
        `${prefix}.*.lifecycle.reported`,
        'app.tunako.vault.rotation.requested',
        'app.tunako.vault.secret.rotated',
        'app.tunako.devices.equipment.returned',
        'app.tunako.home.privacy.requested',
      ],
      handler: (e, tx) => this.handle(e, tx),
    });
  }

  async handle(event: TunakoEvent, tx: PoolClient): Promise<void> {
    const type = event.type;
    if (type === 'app.tunako.id.user.created') return this.userCreated(event.data as never, tx);
    if (type === 'app.tunako.id.user.enabled') return this.userEnabled(event.data as never, tx);
    if (type.endsWith('.lifecycle.reported'))
      return this.lifecycleReported(type.split('.')[2], event.data as never, tx);
    if (type === 'app.tunako.vault.rotation.requested')
      return this.rotationRequested(event.data as never, tx);
    if (type === 'app.tunako.vault.secret.rotated') {
      await tx.query(
        "UPDATE secrets_to_renew SET status = 'renewed', renewed_at = now() WHERE secret_urn = $1",
        [(event.data as { secretUrn: string }).secretUrn],
      );
      return;
    }
    if (type === 'app.tunako.devices.equipment.returned')
      return this.equipmentReturned(event.data as never, tx);
    if (type === 'app.tunako.home.privacy.requested') return this.privacyRequested(event.data as never, tx);
  }

  /** The account exists: the record learns its user, and the OpenFGA tuples that name the person and their reports' manager follow. */
  private async userCreated(
    d: { employeeUrn?: string | null; userId: string; status?: 'planned' | 'active' },
    tx: PoolClient,
  ) {
    if (!d.employeeUrn) return;
    const e = await findByUrn(tx, d.employeeUrn);
    if (!e) return;
    const { rowCount } = await tx.query(
      `UPDATE employees SET user_id = $2, updated_at = now(),
         account_status = CASE WHEN account_status = 'active' THEN 'active' ELSE $3 END
       WHERE id = $1 AND (user_id IS NULL OR user_id = $2)`,
      [e.id, d.userId, d.status ?? 'planned'],
    );
    if (!rowCount) return this.log.warn(`${d.employeeUrn} already has another user: ignored`);
    const { rows: reports } = await tx.query<{ id: string }>(
      'SELECT id FROM employees WHERE manager_id = $1',
      [e.id],
    );
    const boss = e.manager_id
      ? await tx.query<{ user_id: string | null }>('SELECT user_id FROM employees WHERE id = $1', [
          e.manager_id,
        ])
      : null;
    // Written inside the inbox transaction: if it rolls back the event is redelivered and writes them again.
    await this.access.write([
      ...this.access.employeeTuples({ id: e.id, user_id: d.userId }, boss?.rows[0]?.user_id ?? null),
      ...reports.map((r) => ({ user: `user:${d.userId}`, relation: 'manager', object: `employee:${r.id}` })),
    ]);
  }

  /** ID enabled the account (the start date came): the arrivals list shows it active. */
  private async userEnabled(d: { userId: string }, tx: PoolClient) {
    await tx.query("UPDATE employees SET account_status = 'active', updated_at = now() WHERE user_id = $1", [
      d.userId,
    ]);
  }

  private async lifecycleReported(
    app: string,
    d: {
      employeeUrn: string;
      phase: 'arrival' | 'departure';
      status: 'done' | 'failed';
      reason: string | null;
      urns?: Record<string, string>;
    },
    tx: PoolClient,
  ) {
    const e = await findByUrn(tx, d.employeeUrn);
    if (!e) return;
    await tx.query(
      `INSERT INTO lifecycle_steps (employee_id, phase, app, status, reason, updated_at) VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (employee_id, phase, app) DO UPDATE SET status = $4, reason = $5, updated_at = now()`,
      [e.id, d.phase, app, d.status, d.status === 'failed' ? (d.reason ?? 'failed') : null],
    );
    if (d.status === 'done' && d.phase === 'departure') {
      await tx.query(
        "UPDATE checklist_items SET status = 'done', done_at = now() WHERE employee_id = $1 AND phase = 'departure' AND app = $2 AND status = 'open'",
        [e.id, app],
      );
    }
    if (d.urns?.welcomeFolder || d.urns?.hrFolder) {
      await tx.query(
        'UPDATE employees SET welcome_folder_urn = COALESCE($2, welcome_folder_urn), hr_folder_urn = COALESCE($3, hr_folder_urn) WHERE id = $1',
        [e.id, d.urns.welcomeFolder ?? null, d.urns.hrFolder ?? null],
      );
    }
  }

  private async rotationRequested(
    d: { employeeUrn: string | null; secrets: Array<{ secretUrn: string; title: string }> },
    tx: PoolClient,
  ) {
    if (!d.employeeUrn) return;
    const e = await findByUrn(tx, d.employeeUrn);
    if (!e) return;
    for (const s of d.secrets) {
      await tx.query(
        'INSERT INTO secrets_to_renew (id, employee_id, secret_urn, title) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [newId(), e.id, s.secretUrn, s.title],
      );
    }
  }

  private async equipmentReturned(d: { employeeUrn: string }, tx: PoolClient) {
    const e = await findByUrn(tx, d.employeeUrn);
    if (!e) return;
    await tx.query(
      "UPDATE employees SET equipment_status = 'returned', equipment_returned_at = COALESCE(equipment_returned_at, now()), updated_at = now() WHERE id = $1",
      [e.id],
    );
    await tx.query(
      "UPDATE checklist_items SET status = 'done', done_at = now() WHERE employee_id = $1 AND phase = 'departure' AND app = 'devices' AND status = 'open'",
      [e.id],
    );
  }

  /** Says what People holds on a person. An erasure is only partly done: HR records are kept until their retention ends. */
  private async privacyRequested(
    d: { requestUrn: string; kind: 'access' | 'erasure'; subjectUserId: string },
    tx: PoolClient,
  ) {
    const { rows } = await tx.query<EmployeeRow>('SELECT id FROM employees WHERE user_id = $1', [
      d.subjectUserId,
    ]);
    const e = rows[0];
    let summary = 'People holds no record of this person.';
    if (e) {
      const leave = await tx.query('SELECT count(*) AS n FROM leave_requests WHERE employee_id = $1', [e.id]);
      const checklists = await tx.query('SELECT count(*) AS n FROM checklist_items WHERE employee_id = $1', [
        e.id,
      ]);
      summary =
        d.kind === 'access'
          ? `An employee record, ${leave.rows[0].n} leave requests, ${checklists.rows[0].n} checklist items and the leave balance ledger.`
          : 'The employee record and leave history are kept: HR records have a legal retention period. Nothing was erased.';
    }
    await this.outbox.add(
      tx,
      'app.tunako.people.privacy.reported',
      d.requestUrn,
      {
        requestUrn: d.requestUrn,
        app: 'people',
        status: d.kind === 'erasure' && e ? 'partial' : 'done',
        summary,
        exportFileUrn: null,
        refs: [],
      },
      'system',
    );
  }
}

export { UUID };
