import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hire, seedDirectory, startPeople, type TestPeople } from './helpers';

describe('employee records', () => {
  let p: TestPeople;
  let dir: Awaited<ReturnType<typeof seedDirectory>>;

  beforeAll(async () => {
    p = await startPeople();
    await p.seedOrg(['alice', 'hana', 'manon', 'eve', 'zoe'], { admin: ['alice'], hr: ['hana'] });
    dir = await seedDirectory(p);
  });
  afterAll(() => p?.stop());

  const draft = (extra = {}) => ({
    name: 'Eve Martin',
    email: 'eve@example.com',
    jobTitle: 'Accountant',
    teamUrns: [dir.compta.urn],
    startDate: '2027-01-04',
    ...extra,
  });

  it('is a draft first: no event, no account, hidden from everybody but hr and admin', async () => {
    const created = await p.post('hana', '/api/employees', draft());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Eve Martin',
      status: 'draft',
      userId: null,
      jobTitle: 'Accountant',
    });
    expect(await p.outbox('app.tunako.people.employee.joined')).toHaveLength(0);
    expect((await p.get('zoe', `/api/employees/${created.body.id}`)).status).toBe(404);
    expect((await p.get('zoe', '/api/employees?status=draft')).status).toBe(403);
    expect((await p.get('alice', `/api/employees/${created.body.id}`)).status).toBe(200);
    expect((await p.post('zoe', '/api/employees', draft({ email: 'z@example.com' }))).status).toBe(403);
  });

  it('validates once: joined event, tuples, then the account fills userId', async () => {
    const created = (
      await p.post('hana', '/api/employees', draft({ name: 'Vic Valide', email: 'vic@example.com' }))
    ).body;
    const first = await p.post('hana', `/api/employees/${created.id}/validate`);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('validated'); // starts in 2027
    const again = await p.post('hana', `/api/employees/${created.id}/validate`);
    expect(again.status).toBe(200);
    const joined = (await p.outbox('app.tunako.people.employee.joined')).filter(
      (e) => e.subject === created.urn,
    );
    expect(joined).toHaveLength(1);
    expect(joined[0].data).toMatchObject({
      employeeUrn: created.urn,
      userId: null,
      name: 'Vic Valide',
      startDate: '2027-01-04',
      teamUrn: dir.compta.urn,
      type: 'employee',
    });
    // The record is in the organization from the start; the person tuple comes with the account.
    expect(await p.fga.check('user:zoe', 'viewer', `employee:${created.id}`)).toBe(true);
    expect(await p.fga.check('user:vic', 'person', `employee:${created.id}`)).toBe(false);
    await p.publish('app.tunako.id.user.created', 'urn:tunako:acme:id:user:vic', {
      userUrn: 'urn:tunako:acme:id:user:vic',
      userId: 'vic',
      name: 'Vic Valide',
      email: 'vic@example.com',
      kind: 'person',
      status: 'planned',
      employeeUrn: created.urn,
      refs: [],
    });
    await p.drained();
    expect((await p.get('hana', `/api/employees/${created.id}`)).body.userId).toBe('vic');
    expect(await p.fga.check('user:vic', 'person', `employee:${created.id}`)).toBe(true);
  });

  it('refuses an incomplete validation and a cycle in the org chart', async () => {
    const noTeam = (
      await p.post('hana', '/api/employees', {
        name: 'No Team',
        email: 'nt@example.com',
        jobTitle: 'X',
        startDate: '2027-02-01',
      })
    ).body;
    expect((await p.post('hana', `/api/employees/${noTeam.id}/validate`)).status).toBe(400);
    const a = await hire(p, draft({ name: 'Boss', email: 'boss@example.com' }), 'boss');
    const b = await hire(
      p,
      draft({ name: 'Report', email: 'report@example.com', managerId: a.id }),
      'report',
    );
    const cycle = await p.patch('hana', `/api/employees/${a.id}`, { managerId: b.id });
    expect(cycle.status).toBe(400);
    expect(await p.fga.check('user:boss', 'manager', `employee:${b.id}`)).toBe(true);
  });

  it('shows each section to the people its level names (OpenFGA), and never lists a hidden one', async () => {
    const manager = await hire(p, draft({ name: 'Manon Chef', email: 'manon@example.com' }), 'manon');
    const eve = await hire(
      p,
      draft({
        name: 'Eve Salariée',
        email: 'eve2@example.com',
        managerId: manager.id,
        emergencyContact: { name: 'Sam', phone: '0600000000' },
        personalAddress: '1 rue X',
        contractType: 'CDI',
      }),
      'eve',
    );
    const other = await hire(p, draft({ name: 'Zoe Collègue', email: 'zoe@example.com' }), 'zoe');
    const seen = async (user: string) => (await p.get(user, `/api/employees/${eve.id}`)).body;

    // Defaults: contact and job for all, contract for the manager and hr, emergency and personal for hr.
    const colleague = await seen('zoe');
    expect(colleague).toMatchObject({
      name: 'Eve Salariée',
      email: 'eve2@example.com',
      jobTitle: 'Accountant',
    });
    for (const k of ['startDate', 'contractType', 'emergencyContact', 'personalAddress', 'hrFolderUrn'])
      expect(colleague).not.toHaveProperty(k);

    const asManager = await seen('manon');
    expect(asManager).toMatchObject({ contractType: 'CDI', startDate: '2027-01-04' });
    expect(asManager).not.toHaveProperty('emergencyContact');

    const asHr = await seen('hana');
    expect(asHr).toMatchObject({
      emergencyContact: { name: 'Sam', phone: '0600000000' },
      personalAddress: '1 rue X',
      contractType: 'CDI',
    });
    expect(asHr).toHaveProperty('hrFolderUrn');

    const own = await seen('eve');
    expect(own).toMatchObject({
      emergencyContact: { name: 'Sam', phone: '0600000000' },
      personalAddress: '1 rue X',
    });
    expect(own).not.toHaveProperty('hrFolderUrn');

    // Raising a level takes effect at once.
    const changed = await p.put('hana', '/api/settings/visibility', {
      contact: 'manager',
      job: 'all',
      contract: 'hr',
      emergency: 'hr',
      personal: 'self',
    });
    expect(changed.status).toBe(200);
    expect(await seen('zoe')).not.toHaveProperty('email');
    expect(await seen('manon')).not.toHaveProperty('contractType');
    expect(await seen('manon')).toHaveProperty('email');
    expect(await seen('hana')).not.toHaveProperty('personalAddress'); // `self`: not even hr
    expect(await seen('eve')).toHaveProperty('personalAddress');
    expect((await p.put('zoe', '/api/settings/visibility', changed.body)).status).toBe(403);
    expect(
      (await p.put('hana', '/api/settings/visibility', { ...changed.body, personal: 'all' })).status,
    ).toBe(400);
    await p.put('hana', '/api/settings/visibility', {
      contact: 'all',
      job: 'all',
      contract: 'manager',
      emergency: 'hr',
      personal: 'hr',
    });
    expect(other.id).toBeTruthy();
  });

  it('writes who read or changed which section to the access log, for the DPO', async () => {
    await p.put('alice', '/api/settings/roles', { hr: ['hana'], dpo: ['manon'], director: [] });
    const { body: list } = await p.get('hana', '/api/employees?q=Eve Salariée');
    const eve = list[0];
    await p.get('hana', `/api/employees/${eve.id}`);
    await p.patch('hana', `/api/employees/${eve.id}`, { phone: '0472000000' });
    await p.get('eve', `/api/employees/${eve.id}`); // reading your own record is not logged
    expect((await p.get('hana', '/api/access-log')).status).toBe(403);
    const log = (await p.get('manon', `/api/access-log?employeeId=${eve.id}`)).body;
    const mine = log.items.filter((i: any) => i.actorId === 'hana');
    expect(mine.some((i: any) => i.section === 'emergency' && i.action === 'view')).toBe(true);
    expect(mine.some((i: any) => i.section === 'contact' && i.action === 'edit')).toBe(true);
    expect(log.items.some((i: any) => i.actorId === 'eve')).toBe(false);
    expect((await p.get('alice', '/api/access-log?limit=1')).body.items).toHaveLength(1);
  });

  it('keeps a change of team for its day, then publishes team.changed and updated', async () => {
    const { body: list } = await p.get('hana', '/api/employees?q=Zoe Coll');
    const zoe = list[0];
    const gestion = dir.gestion.urn;
    const r = await p.patch('hana', `/api/employees/${zoe.id}`, {
      teamUrns: [gestion],
      jobTitle: 'Head',
      effectiveOn: '2026-12-20',
    });
    expect(r.status).toBe(200);
    expect(r.body.teamUrn).toBe(dir.compta.urn); // not yet
    expect(r.body.jobTitle).toBe('Accountant');
    expect(await p.outbox('app.tunako.people.employee.team.changed')).toHaveLength(0);
    p.clock.freeze('2026-12-21T09:00:00Z');
    await p.jobs.run();
    const after = (await p.get('hana', `/api/employees/${zoe.id}`)).body;
    expect(after).toMatchObject({ teamUrn: gestion, jobTitle: 'Head' });
    const changed = (await p.outbox('app.tunako.people.employee.team.changed')).filter(
      (e) => e.subject === zoe.urn,
    );
    expect(changed).toHaveLength(1);
    expect(changed[0].data).toMatchObject({
      teamUrns: [gestion],
      previousTeamUrns: [dir.compta.urn],
      jobTitle: 'Head',
    });
    p.clock.freeze('2026-12-11T10:00:00Z');
  });

  it('erases a draft made by mistake with a deleted event, never an employee with an account', async () => {
    const d = (await p.post('hana', '/api/employees', draft({ name: 'Oops', email: 'oops@example.com' })))
      .body;
    expect((await p.del('hana', `/api/employees/${d.id}`)).status).toBe(204);
    expect((await p.outbox('app.tunako.people.employee.deleted')).some((e) => e.subject === d.urn)).toBe(
      true,
    );
    const { body: list } = await p.get('hana', '/api/employees?q=Eve Salariée');
    expect((await p.del('hana', `/api/employees/${list[0].id}`)).status).toBe(409);
  });
});
