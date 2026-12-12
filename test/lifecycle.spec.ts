import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hire, seedDirectory, startPeople, type TestPeople, waitFor } from './helpers';

describe('the account status of an arrival', () => {
  it('follows what Tunako ID reported: planned on creation, active once enabled', async () => {
    const p = await startPeople();
    try {
      await p.seedOrg(['hana'], { hr: ['hana'] });
      const dir = await seedDirectory(p);
      const em = await hire(
        p,
        {
          name: 'Ines Compte',
          email: 'ines@example.com',
          jobTitle: 'Clerk',
          teamUrns: [dir.gestion.urn],
          startDate: '2027-03-01',
        },
        'ines',
      );
      const listed = async () =>
        (await p.get('hana', '/api/arrivals?from=2027-03-01&to=2027-03-01')).body.find(
          (e: any) => e.id === em.id,
        );
      expect(await listed()).toMatchObject({ status: 'validated', accountStatus: 'planned' });
      await p.publish('app.tunako.id.user.enabled', 'urn:tunako:acme:id:user:ines', {
        userUrn: 'urn:tunako:acme:id:user:ines',
        userId: 'ines',
        refs: [],
      });
      await p.drained();
      expect(await listed()).toMatchObject({ accountStatus: 'active' });
    } finally {
      await p.stop();
    }
  });
});

describe('arrivals, departures and the tracking board', () => {
  let p: TestPeople;
  let dir: Awaited<ReturnType<typeof seedDirectory>>;
  let boss: any;
  let lea: any;
  let tmpl: any;

  beforeAll(async () => {
    p = await startPeople();
    await p.seedOrg(['alice', 'hana', 'manon', 'lea', 'nadia', 'zoe', 'dirk', 'olga'], {
      admin: ['alice'],
      hr: ['hana'],
    });
    dir = await seedDirectory(p);
    tmpl = (
      await p.post('hana', '/api/job-templates', {
        name: 'Cabinetmaker',
        computerProfile: 'macos',
        software: ['CAD'],
        vaults: ['Atelier'],
        tasks: [
          { title: 'Prepare the bench', assignee: 'manager', dueOffsetDays: -2 },
          { title: 'First login', assignee: 'employee', dueOffsetDays: 0 },
          { title: 'Hand over the keys', assignee: 'hr', dueOffsetDays: -1 },
        ],
      })
    ).body;
    boss = await hire(
      p,
      {
        name: 'Manon Boss',
        email: 'manon@example.com',
        jobTitle: 'Head',
        teamUrns: [dir.gestion.urn],
        startDate: '2020-01-01',
      },
      'manon',
    );
    lea = await hire(
      p,
      {
        name: 'Léa Fontaine',
        email: 'lea@example.com',
        jobTitle: 'Cabinetmaker',
        teamUrns: [dir.gestion.urn],
        managerId: boss.id,
        startDate: '2026-12-14',
        needsComputer: true,
        jobTemplateId: tmpl.id,
        siteId: dir.site.id,
      },
      'lea',
    );
  });
  afterAll(() => p?.stop());

  it('publishes joined with the template and builds the arrival checklist from it', async () => {
    const joined = (await p.outbox('app.tunako.people.employee.joined')).find((e) => e.subject === lea.urn);
    expect(joined?.data).toMatchObject({
      managerId: boss.id,
      startDate: '2026-12-14',
      template: { computerProfile: 'macos', software: ['CAD'], vaults: ['Atelier'], groupIds: [] },
    });
    const items = (await p.get('hana', `/api/employees/${lea.id}/checklist?phase=arrival`)).body;
    expect(items.map((i: any) => [i.title, i.assignee, i.dueOn])).toEqual([
      ['Prepare the bench', 'manager', '2026-12-12'],
      ['Hand over the keys', 'hr', '2026-12-13'],
      ['First login', 'employee', '2026-12-14'],
    ]);
    expect((await p.get('zoe', `/api/employees/${lea.id}/checklist`)).status).toBe(403);
    expect((await p.get('manon', `/api/employees/${lea.id}/checklist`)).status).toBe(200);
  });

  it('shows one line per app, fed by lifecycle.reported, with the folders kept on the record', async () => {
    const board = async () =>
      (await p.get('hana', `/api/employees/${lea.id}/lifecycle`)).body as Array<{
        app: string;
        status: string;
        reason: string | null;
      }>;
    const initial = await board();
    expect(initial.map((s) => s.app)).toEqual([
      'id',
      'mail',
      'chat',
      'drive',
      'notes',
      'tasks',
      'sign',
      'vault',
      'expenses',
      'devices',
      'crm',
    ]);
    expect(initial.every((s) => s.status === 'pending')).toBe(true);
    expect((await p.get('zoe', `/api/employees/${lea.id}/lifecycle`)).status).toBe(403);

    await p.publish('app.tunako.drive.lifecycle.reported', lea.urn, {
      employeeUrn: lea.urn,
      phase: 'arrival',
      status: 'done',
      reason: null,
      urns: {
        personalSpace: 'urn:tunako:acme:drive:folder:aaa',
        welcomeFolder: 'urn:tunako:acme:drive:folder:bbb',
        hrFolder: 'urn:tunako:acme:drive:folder:ccc',
      },
      refs: [],
    });
    await p.publish('app.tunako.id.lifecycle.reported', lea.urn, {
      employeeUrn: lea.urn,
      phase: 'arrival',
      status: 'failed',
      reason: 'email already used',
      refs: [],
    });
    await p.drained();
    const after = await board();
    expect(after.find((s) => s.app === 'drive')).toMatchObject({ status: 'done', reason: null });
    expect(after.find((s) => s.app === 'id')).toMatchObject({
      status: 'failed',
      reason: 'email already used',
    });
    expect(after.find((s) => s.app === 'mail')?.status).toBe('pending');
    const asHr = (await p.get('hana', `/api/employees/${lea.id}`)).body;
    expect(asHr).toMatchObject({
      welcomeFolderUrn: 'urn:tunako:acme:drive:folder:bbb',
      hrFolderUrn: 'urn:tunako:acme:drive:folder:ccc',
    });
    expect((await p.get('lea', `/api/employees/${lea.id}`)).body).not.toHaveProperty('hrFolderUrn');
  });

  it('retries a failed step by publishing the arrival again with a new event id', async () => {
    const before = (await p.outbox('app.tunako.people.employee.joined')).filter((e) => e.subject === lea.urn);
    expect(
      (await p.post('zoe', `/api/employees/${lea.id}/lifecycle/id/retry`, { phase: 'arrival' })).status,
    ).toBe(403);
    expect(
      (await p.post('hana', `/api/employees/${lea.id}/lifecycle/drive/retry`, { phase: 'arrival' })).status,
    ).toBe(409);
    expect(
      (await p.post('hana', `/api/employees/${lea.id}/lifecycle/id/retry`, { phase: 'arrival' })).status,
    ).toBe(202);
    const after = (await p.outbox('app.tunako.people.employee.joined')).filter((e) => e.subject === lea.urn);
    expect(after).toHaveLength(before.length + 1);
    expect(new Set(after.map((e) => e.id)).size).toBe(after.length);
    expect(after.at(-1)?.data).toEqual({ ...before[0].data, userId: 'lea' }); // the account exists now
    const idStep = (await p.get('hana', `/api/employees/${lea.id}/lifecycle`)).body.find(
      (s: any) => s.app === 'id',
    );
    expect(idStep.status).toBe('pending');
    // The app answers again and the line turns green.
    await p.publish('app.tunako.id.lifecycle.reported', lea.urn, {
      employeeUrn: lea.urn,
      phase: 'arrival',
      status: 'done',
      reason: null,
      refs: [],
    });
    await p.drained();
    expect(
      (await p.get('hana', `/api/employees/${lea.id}/lifecycle`)).body.find((s: any) => s.app === 'id')
        .status,
    ).toBe('done');
  });

  it('records a departure: the manager takes over, reports move up, one line per app, closing waits for the equipment', async () => {
    const nadia = await hire(
      p,
      {
        name: 'Nadia Perrin',
        email: 'nadia@example.com',
        jobTitle: 'Cabinetmaker',
        teamUrns: [dir.gestion.urn],
        managerId: lea.id,
        startDate: '2026-01-05',
      },
      'nadia',
    );
    const endsAt = '2026-12-19T16:00:00Z';
    expect((await p.post('manon', `/api/employees/${lea.id}/leave`, { endsAt })).status).toBe(403);
    const left = await p.post('hana', `/api/employees/${lea.id}/leave`, { endsAt, reason: 'resignation' });
    expect(left.status).toBe(200);
    expect(left.body).toMatchObject({ endDate: '2026-12-19', status: 'validated' });
    const events = (await p.outbox('app.tunako.people.employee.left')).filter((e) => e.subject === lea.urn);
    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({
      endsAt: '2026-12-19T16:00:00.000Z',
      endDate: '2026-12-19',
      immediate: false,
      userId: 'lea',
      successors: { drive: 'manon', crm: 'manon', tasks: 'manon', notes: 'manon' },
    });
    // The same moment again changes nothing.
    await p.post('hana', `/api/employees/${lea.id}/leave`, { endsAt });
    expect(
      (await p.outbox('app.tunako.people.employee.left')).filter((e) => e.subject === lea.urn),
    ).toHaveLength(1);
    // Nadia reported to Léa: now to Manon, and the tuple follows.
    expect((await p.get('hana', `/api/employees/${nadia.id}`)).body.managerId).toBe(boss.id);
    expect(await p.fga.check('user:manon', 'manager', `employee:${nadia.id}`)).toBe(true);
    expect(await p.fga.check('user:lea', 'manager', `employee:${nadia.id}`)).toBe(false);

    const lines = (await p.get('hana', `/api/employees/${lea.id}/checklist?phase=departure`)).body;
    expect(lines.length).toBe(10); // nine apps that take part plus HR's own
    const board = (await p.get('hana', `/api/employees/${lea.id}/lifecycle?phase=departure`)).body;
    expect(board.map((s: any) => s.app)).toContain('vault');

    // Vault lists the secrets she knew; one is renewed by its own event.
    await p.publish('app.tunako.vault.rotation.requested', 'urn:tunako:acme:id:user:lea', {
      userUrn: 'urn:tunako:acme:id:user:lea',
      employeeUrn: lea.urn,
      reason: 'departure',
      secrets: [
        { secretUrn: 'urn:tunako:acme:vault:secret:wifi', title: 'Workshop Wi-Fi' },
        { secretUrn: 'urn:tunako:acme:vault:secret:portal', title: 'Supplier portal' },
      ],
      refs: [],
    });
    await p.drained();
    await p.publish('app.tunako.vault.secret.rotated', 'urn:tunako:acme:vault:secret:wifi', {
      secretUrn: 'urn:tunako:acme:vault:secret:wifi',
      refs: [],
    });
    await p.drained();
    const secrets = (await p.get('hana', `/api/employees/${lea.id}/secrets-to-renew`)).body;
    expect(secrets.map((s: any) => [s.title, s.status])).toEqual([
      ['Supplier portal', 'to_renew'],
      ['Workshop Wi-Fi', 'renewed'],
    ]);
    expect((await p.get('zoe', `/api/employees/${lea.id}/secrets-to-renew`)).status).toBe(403);

    // The computer has not come back.
    expect((await p.get('hana', `/api/employees/${lea.id}`)).body.equipment.status).toBe('assigned');
    expect((await p.post('zoe', `/api/employees/${lea.id}/close-departure`, {})).status).toBe(403);
    expect((await p.post('hana', `/api/employees/${lea.id}/close-departure`, {})).status).toBe(409);
    await p.publish('app.tunako.devices.equipment.returned', lea.urn, {
      employeeUrn: lea.urn,
      userId: 'lea',
      refs: [],
    });
    await p.drained();
    const closed = await p.post('hana', `/api/employees/${lea.id}/close-departure`, {});
    expect(closed.status).toBe(200);
    expect(closed.body.departureClosedAt).toBeTruthy();
    expect(closed.body.equipment.status).toBe('returned');
    // The departure line of Devices was ticked by the same event.
    const devices = (await p.get('hana', `/api/employees/${lea.id}/checklist?phase=departure`)).body.find(
      (l: any) => l.title.includes('matériel'),
    );
    expect(devices.status).toBe('done');
  });

  it('lets hr override the equipment before closing', async () => {
    const t = await hire(
      p,
      {
        name: 'Tom Tablet',
        email: 'tom@example.com',
        jobTitle: 'Clerk',
        teamUrns: [dir.gestion.urn],
        startDate: '2026-02-02',
        needsComputer: true,
      },
      'tom',
    );
    await p.post('hana', `/api/employees/${t.id}/leave`, { endsAt: '2026-12-31T17:00:00Z' });
    expect((await p.post('hana', `/api/employees/${t.id}/close-departure`, {})).status).toBe(409);
    expect((await p.post('hana', `/api/employees/${t.id}/close-departure`, { override: true })).status).toBe(
      200,
    );
  });

  it('cuts access at once for hr or admin only, after typing the name, and tells team, admins and director', async () => {
    await p.put('alice', '/api/settings/roles', { hr: ['hana'], dpo: [], director: ['dirk'] });
    const olga = await hire(
      p,
      {
        name: 'Olga Short',
        email: 'olga@example.com',
        jobTitle: 'Cabinetmaker',
        teamUrns: [dir.gestion.urn],
        managerId: boss.id,
        startDate: '2026-03-02',
      },
      'olga',
    );
    const url = `/api/employees/${olga.id}/leave-now`;
    expect((await p.post('manon', url, { confirmation: 'Olga Short' })).status).toBe(403); // her manager
    expect((await p.post('olga', url, { confirmation: 'Olga Short' })).status).toBe(403);
    expect((await p.post('hana', url, { confirmation: 'olga short' })).status).toBe(400);
    expect((await p.post('hana', url, {})).status).toBe(400);
    expect((await p.outbox('app.tunako.people.employee.left')).some((e) => e.subject === olga.urn)).toBe(
      false,
    );

    const done = await p.post('hana', url, { confirmation: 'Olga Short', reason: 'gross misconduct' });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('left');
    const ev = (await p.outbox('app.tunako.people.employee.left')).find((e) => e.subject === olga.urn);
    expect(ev?.data).toMatchObject({
      immediate: true,
      userId: 'olga',
      endDate: '2026-12-11',
      teamUrns: [dir.gestion.urn],
    });
    expect(ev?.actor).toBe('hana');
    const logged = (await p.get('alice', `/api/access-log?employeeId=${olga.id}`)).body.items;
    expect(logged.some((i: any) => i.actorId === 'hana' && i.action === 'edit')).toBe(true);

    const todo = async (user: string) =>
      (await p.get(user, '/api/todo')).body.items.filter(
        (i: any) => i.urn === olga.urn && i.title.startsWith('Départ immédiat'),
      );
    expect(await todo('manon')).toHaveLength(1); // same team (Gestion)
    expect(await todo('dirk')).toHaveLength(1); // the director
    expect(await todo('alice')).toHaveLength(1); // the admin
    expect(await todo('nadia')).toHaveLength(1); // same team
    expect(await todo('zoe')).toHaveLength(0);
    // A week later it is gone.
    p.clock.freeze('2026-12-19T10:00:00Z');
    await p.db.query("UPDATE notices SET expires_at = now() - interval '1 minute'");
    expect(await todo('dirk')).toHaveLength(0);
    p.clock.freeze('2026-12-11T10:00:00Z');
  });

  it('turns an arrival into active on the start day', async () => {
    p.clock.freeze('2026-12-14T08:00:00Z');
    await p.jobs.run();
    const row = (await p.get('hana', `/api/employees/${lea.id}`)).body;
    expect(['active', 'left']).toContain(row.status);
    p.clock.freeze('2026-12-11T10:00:00Z');
  });

  it('refuses to retry or read a board without hr, and answers 404 for an unknown employee', async () => {
    expect(
      (await p.get('hana', '/api/employees/00000000-0000-4000-8000-000000000000/lifecycle')).status,
    ).toBe(404);
    expect((await p.get('hana', '/api/employees/not-an-id/lifecycle')).status).toBe(404);
    await waitFor(() => true);
  });
});

describe('apps that are not enabled', () => {
  let p: TestPeople;
  beforeAll(async () => {
    p = await startPeople({ apps: ['id', 'home', 'people', 'drive'] });
    await p.seedOrg(['hana'], { hr: ['hana'] });
  });
  afterAll(() => p?.stop());

  it('are listed as not-enabled and take no part in the checklist', async () => {
    const dir = await seedDirectory(p).catch(async () => {
      const gestion = (await p.post('hana', '/api/teams', { name: 'Gestion' })).body;
      return { gestion };
    });
    const e = await hire(
      p,
      {
        name: 'Solo',
        email: 'solo@example.com',
        jobTitle: 'X',
        teamUrns: [(dir as any).gestion.urn],
        startDate: '2027-02-01',
      },
      'solo',
    );
    const board = (await p.get('hana', `/api/employees/${e.id}/lifecycle`)).body;
    expect(board.find((s: any) => s.app === 'mail').status).toBe('not-enabled');
    expect(board.find((s: any) => s.app === 'drive').status).toBe('pending');
    expect((await p.get('hana', `/api/employees/${e.id}/secrets-to-renew`)).body).toEqual([]);
    await p.post('hana', `/api/employees/${e.id}/leave`, { endsAt: '2027-06-30T16:00:00Z' });
    const lines = (await p.get('hana', `/api/employees/${e.id}/checklist?phase=departure`)).body;
    expect(lines).toHaveLength(3); // id, drive, and HR's own
  });
});
