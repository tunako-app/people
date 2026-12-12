import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hire, seedDirectory, startPeople, type TestPeople } from './helpers';

describe('teams, sites, guests, roles, the card and the To do list', () => {
  let p: TestPeople;
  let dir: Awaited<ReturnType<typeof seedDirectory>>;
  let boss: any;
  let eve: any;

  beforeAll(async () => {
    p = await startPeople();
    await p.seedOrg(['alice', 'hana', 'manon', 'eve', 'zoe', 'stranger-in-org'], {
      admin: ['alice'],
      hr: ['hana'],
    });
    dir = await seedDirectory(p);
    boss = await hire(
      p,
      {
        name: 'Manon Chef',
        email: 'manon@example.com',
        jobTitle: 'Head',
        teamUrns: [dir.gestion.urn],
        startDate: '2020-01-01',
        siteId: dir.site.id,
      },
      'manon',
    );
    eve = await hire(
      p,
      {
        name: 'Eve Martin',
        email: 'eve@example.com',
        jobTitle: 'Accountant',
        teamUrns: [dir.compta.urn, dir.gestion.urn],
        managerId: boss.id,
        startDate: '2025-03-03',
        probationEndDate: '2026-12-20',
        siteId: dir.site.id,
        phone: '0472000000',
      },
      'eve',
    );
  });
  afterAll(() => p?.stop());

  describe('teams and sites', () => {
    it('publishes team events and keeps a tree with one name per parent', async () => {
      expect((await p.outbox('app.tunako.people.team.created')).map((e) => e.data.name)).toEqual([
        'Gestion',
        'Comptabilité',
      ]);
      expect((await p.outbox('app.tunako.people.team.created'))[1].data.parentUrn).toBe(dir.gestion.urn);
      expect(
        (await p.post('hana', '/api/teams', { name: 'comptabilité', parentId: dir.gestion.id })).status,
      ).toBe(409);
      expect((await p.post('zoe', '/api/teams', { name: 'Nope' })).status).toBe(403);
      expect(
        (await p.patch('hana', `/api/teams/${dir.gestion.id}`, { parentId: dir.compta.id })).status,
      ).toBe(400); // a cycle
      const upd = await p.patch('hana', `/api/teams/${dir.compta.id}`, { leadId: eve.id });
      expect(upd.body).toMatchObject({ leadId: eve.id, memberCount: 1 });
      const ev = (await p.outbox('app.tunako.people.team.updated')).find((e) => e.subject === dir.compta.urn);
      expect(ev?.data.changed).toEqual(['leadId']);
      expect(
        (await p.get('zoe', `/api/teams/${dir.compta.id}/members`)).body.map((m: any) => m.name),
      ).toEqual(['Eve Martin']);
      expect((await p.del('hana', `/api/teams/${dir.compta.id}`)).status).toBe(409);
      const tmp = (await p.post('hana', '/api/teams', { name: 'Temp' })).body;
      expect((await p.del('hana', `/api/teams/${tmp.id}`)).status).toBe(204);
      expect((await p.outbox('app.tunako.people.team.deleted')).some((e) => e.subject === tmp.urn)).toBe(
        true,
      );
      expect((await p.get('zoe', `/api/teams/${tmp.id}`)).status).toBe(404);
    });

    it('puts a person in several teams, the first one primary', async () => {
      const got = (await p.get('zoe', `/api/employees/${eve.id}`)).body;
      expect(got.teamUrns).toEqual([dir.compta.urn, dir.gestion.urn]);
      expect(got.teamUrn).toBe(dir.compta.urn);
      expect(
        (await p.get('zoe', `/api/employees?teamUrn=${dir.gestion.urn}`)).body.map((e: any) => e.name).sort(),
      ).toEqual(['Eve Martin', 'Manon Chef']);
    });

    it('refuses to delete a site people work at', async () => {
      expect((await p.del('hana', `/api/sites/${dir.site.id}`)).status).toBe(409);
      const s = (
        await p.post('hana', '/api/sites', { name: 'Paris', country: 'fr', timeZone: 'Europe/Paris' })
      ).body;
      expect(s.country).toBe('FR');
      expect(
        (await p.post('hana', '/api/sites', { name: 'Nowhere', country: 'FR', timeZone: 'Mars/Base' }))
          .status,
      ).toBe(400);
      expect((await p.del('hana', `/api/sites/${s.id}`)).status).toBe(204);
    });

    it('draws the org chart by manager and by team, current employees only', async () => {
      const byManager = (await p.get('zoe', '/api/orgchart')).body;
      const top = byManager.find((n: any) => n.employee.id === boss.id);
      expect(top.reports.map((n: any) => n.employee.name)).toEqual(['Eve Martin']);
      expect((await p.get('zoe', `/api/orgchart?root=${boss.id}&depth=1`)).body[0].reports).toEqual([]);
      expect((await p.get('zoe', '/api/orgchart?root=00000000-0000-4000-8000-000000000000')).status).toBe(
        404,
      );
      const byTeam = (await p.get('zoe', '/api/orgchart?by=team')).body;
      expect(byTeam[0].team.name).toBe('Gestion');
      expect(byTeam[0].reports[0].team.name).toBe('Comptabilité');
      expect(byTeam[0].reports[0].members.map((m: any) => m.name)).toEqual(['Eve Martin']);
      expect((await p.get('zoe', `/api/employees/${boss.id}/reports`)).body.map((e: any) => e.name)).toEqual([
        'Eve Martin',
      ]);
    });
  });

  describe('guests', () => {
    it('needs an end date and a sponsor, is validated like a record and expires on its own', async () => {
      const base = {
        name: 'Gaston Guest',
        email: 'gaston@partner.example',
        jobTitle: 'Auditor',
        type: 'guest',
        teamUrns: [dir.gestion.urn],
        startDate: '2026-12-01',
      };
      expect((await p.post('hana', '/api/employees', base)).status).toBe(400);
      expect((await p.post('hana', '/api/employees', { ...base, endDate: '2026-12-18' })).status).toBe(400); // no sponsor
      expect(
        (await p.post('hana', '/api/employees', { ...base, endDate: '2026-12-18', sponsorId: 'nobody' }))
          .status,
      ).toBe(400);
      expect((await p.post('hana', '/api/employees', { ...base, type: 'intern' })).status).toBe(400);
      const g = await hire(p, { ...base, endDate: '2026-12-18', sponsorId: boss.id }, 'gaston');
      expect(g).toMatchObject({ type: 'guest', sponsorId: boss.id, endDate: '2026-12-18' });
      const joined = (await p.outbox('app.tunako.people.employee.joined')).find((e) => e.subject === g.urn);
      expect(joined?.data).toMatchObject({ type: 'guest', endDate: '2026-12-18', sponsorId: boss.id });
      expect((await p.get('zoe', '/api/employees?type=guest')).body.map((e: any) => e.name)).toEqual([
        'Gaston Guest',
      ]);

      // The sponsor is reminded a week before.
      p.clock.freeze('2026-12-12T08:00:00Z');
      const reminder = (await p.get('manon', '/api/todo')).body.items.find((i: any) => i.urn === g.urn);
      expect(reminder.title).toContain('18 décembre 2026');
      expect((await p.get('zoe', '/api/todo')).body.items.some((i: any) => i.urn === g.urn)).toBe(false);

      // The end date comes: People records the departure, ID has already expired the account by itself.
      p.clock.freeze('2026-12-19T08:00:00Z');
      await p.jobs.run();
      expect((await p.get('hana', `/api/employees/${g.id}`)).body.status).toBe('left');
      const left = (await p.outbox('app.tunako.people.employee.left')).filter((e) => e.subject === g.urn);
      expect(left).toHaveLength(1);
      expect(left[0].data).toMatchObject({ endDate: '2026-12-18', userId: 'gaston', immediate: false });
      p.clock.freeze('2026-12-11T10:00:00Z');
    });
  });

  describe('my record, the photo and the export', () => {
    it('lets a person change only their contact details', async () => {
      const mine = await p.patch('eve', '/api/me/employee', {
        phone: '0699999999',
        personalAddress: '2 rue Y',
        emergencyContact: { name: 'Sam', phone: '0600000000' },
        jobTitle: 'CEO',
      });
      expect(mine.status).toBe(200);
      expect(mine.body).toMatchObject({
        phone: '0699999999',
        personalAddress: '2 rue Y',
        jobTitle: 'Accountant',
      });
      expect((await p.get('eve', '/api/me/employee')).body.emergencyContact).toEqual({
        name: 'Sam',
        phone: '0600000000',
      });
      expect((await p.get('alice', '/api/me/employee')).status).toBe(404); // the bootstrap admin has no record
      const upd = (await p.outbox('app.tunako.people.employee.updated'))
        .filter((e) => e.subject === eve.urn)
        .at(-1);
      expect(upd?.data.changed.sort()).toEqual(['emergencyContact', 'personalAddress', 'phone']);
    });

    it('stores a small picture for the card and refuses a large one', async () => {
      const form = new FormData();
      form.append(
        'file',
        new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }),
        'me.png',
      );
      const put = await fetch(`${p.url}/api/employees/${eve.id}/photo`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${await p.token('eve')}` },
        body: form,
      });
      expect(put.status).toBe(200);
      const body: any = await put.json();
      expect(body.photoUrl).toContain(`/api/employees/${eve.id}/photo?v=1`);
      const img = await fetch(body.photoUrl.replace(p.cfg.appUrls.people, p.url));
      expect(img.status).toBe(200);
      expect(img.headers.get('content-type')).toContain('image/png');
      const big = new FormData();
      big.append('file', new Blob([Buffer.alloc(1_500_000)], { type: 'image/png' }), 'big.png');
      const tooBig = await fetch(`${p.url}/api/employees/${eve.id}/photo`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${await p.token('eve')}` },
        body: big,
      });
      expect(tooBig.status).toBe(413);
      const other = await fetch(`${p.url}/api/employees/${boss.id}/photo`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${await p.token('eve')}` },
        body: form,
      });
      expect(other.status).toBe(403);
    });

    it('exports the list as CSV with what the caller may read only, and logs it', async () => {
      const hr = (await p.get('hana', '/api/employees/export')).body as string;
      expect(hr.split('\n')[0]).toBe('name,email,phone,jobTitle,type,teams,manager,site,startDate,endDate');
      expect(hr).toContain(
        'Eve Martin,eve@example.com,0699999999,Accountant,employee,Comptabilité|Gestion,Manon Chef,Lyon,2025-03-03,',
      );
      const colleague = (await p.get('zoe', '/api/employees/export')).body as string;
      expect(colleague).toContain('Eve Martin,eve@example.com');
      expect(colleague).not.toContain('2025-03-03');
      expect(
        (await p.get('alice', '/api/access-log')).body.items.some(
          (i: any) => i.action === 'export' && i.section === 'list',
        ),
      ).toBe(true);
    });
  });

  describe('roles', () => {
    it("are the admin's: hr, dpo and director become tuples on the organization", async () => {
      expect((await p.put('hana', '/api/settings/roles', { hr: [], dpo: [], director: [] })).status).toBe(
        403,
      );
      expect(
        (await p.put('alice', '/api/settings/roles', { hr: ['hana'], dpo: [], director: ['nobody-here'] }))
          .status,
      ).toBe(400);
      const ok = await p.put('alice', '/api/settings/roles', {
        hr: ['hana', 'zoe'],
        dpo: ['eve'],
        director: ['manon'],
      });
      expect(ok.body).toEqual({ hr: ['hana', 'zoe'], dpo: ['eve'], director: ['manon'] });
      expect(await p.fga.check('user:zoe', 'hr', p.org)).toBe(true);
      expect(await p.fga.check('user:manon', 'director', p.org)).toBe(true);
      expect(
        (await p.put('alice', '/api/settings/roles', { hr: ['hana'], dpo: [], director: [] })).status,
      ).toBe(400); // a director stays
      const swapped = await p.put('alice', '/api/settings/roles', {
        hr: ['hana'],
        dpo: [],
        director: ['alice'],
      });
      expect(swapped.status).toBe(200);
      expect(await p.fga.check('user:zoe', 'hr', p.org)).toBe(false);
      expect(await p.fga.check('user:manon', 'director', p.org)).toBe(false);
      expect((await p.get('zoe', '/api/settings/roles')).status).toBe(403);
      expect((await p.get('hana', '/api/settings/roles')).status).toBe(200);
    });
  });

  describe('the To do list', () => {
    it('asks the manager for the probation review and the checklist items, and drops them once done', async () => {
      p.clock.freeze('2026-12-12T08:00:00Z');
      const todo = async (user: string) => (await p.get(user, '/api/todo')).body;
      const first = await todo('manon');
      const probation = first.items.find((i: any) => i.title.startsWith("Bilan de période d'essai"));
      expect(probation).toMatchObject({ urn: eve.urn, due: '2026-12-20T00:00:00.000Z' });
      expect(probation.actions[0]).toMatchObject({
        method: 'POST',
        path: `/api/employees/${eve.id}/probation`,
        body: { outcome: 'confirmed' },
      });
      expect((await todo('zoe')).items).toEqual([]);
      expect(await p.get('manon', '/api/todo').then((r) => r.status)).toBe(200);
      expect((await p.get(null, '/api/todo')).status).toBe(401);
      expect((await p.get('manon', '/api/todo?limit=1')).body.items).toHaveLength(1);
      expect((await p.get('manon', '/api/todo?limit=1')).body.count).toBe(first.count);
      const en = (await p.call('manon', 'GET', '/api/todo', undefined, { 'Accept-Language': 'en' })).body;
      expect(en.items.find((i: any) => i.urn === eve.urn).title).toContain('Probation review');

      expect(
        (await p.post('zoe', `/api/employees/${eve.id}/probation`, { outcome: 'confirmed' })).status,
      ).toBe(403);
      expect(
        (await p.post('manon', `/api/employees/${eve.id}/probation`, { outcome: 'extended' })).status,
      ).toBe(400);
      const ext = await p.post('manon', `/api/employees/${eve.id}/probation`, {
        outcome: 'extended',
        newEndDate: '2027-02-20',
        comment: 'more time',
      });
      expect(ext.body).toMatchObject({
        probationEndDate: '2027-02-20',
        probation: { status: 'extended', decidedBy: 'manon' },
      });
      expect((await todo('manon')).items.some((i: any) => i.urn === eve.urn)).toBe(false);
      expect((await p.get('manon', '/api/probations?withinDays=400')).body.map((e: any) => e.name)).toEqual([
        'Eve Martin',
      ]);
      expect((await p.get('zoe', '/api/probations?withinDays=400')).body).toEqual([]);
      p.clock.freeze('2026-12-11T10:00:00Z');
    });

    it('ticks a checklist item from the To do list', async () => {
      const added = await p.post('manon', `/api/employees/${eve.id}/checklist`, {
        phase: 'arrival',
        title: 'Plan the first week',
        assignee: 'manager',
        dueOn: '2026-12-15',
      });
      expect(added.status).toBe(201);
      const item = (await p.get('manon', '/api/todo')).body.items.find((i: any) =>
        i.title.startsWith('Plan the first week'),
      );
      expect(item.actions[0]).toMatchObject({ id: 'done', method: 'PATCH', body: { status: 'done' } });
      expect(
        (await p.patch('zoe', `/api/employees/${eve.id}/checklist/${added.body.id}`, { status: 'done' }))
          .status,
      ).toBe(403);
      const done = await p.patch('manon', `/api/employees/${eve.id}/checklist/${added.body.id}`, {
        status: 'done',
      });
      expect(done.body).toMatchObject({ status: 'done' });
      expect(
        (await p.get('manon', '/api/todo')).body.items.some((i: any) =>
          i.title.startsWith('Plan the first week'),
        ),
      ).toBe(false);
    });
  });

  describe('cards', () => {
    const card = (user: string | null, urn: string) =>
      p.get(user, `/api/refs/describe?urn=${encodeURIComponent(urn)}`);

    it('describe an employee: 200 for the organization, 403 outside it, 404 for an unknown one', async () => {
      const ok = await card('zoe', eve.urn);
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({
        urn: eve.urn,
        app: 'people',
        type: 'employee',
        title: 'Eve Martin',
        subtitle: 'Accountant',
        url: `${p.cfg.appUrls.people}/r/${eve.urn}`,
      });
      expect((await card('outsider', eve.urn)).status).toBe(403);
      expect((await card('outsider', eve.urn)).body).toEqual({ urn: eve.urn, restricted: true });
      const unknown = 'urn:tunako:acme:people:employee:00000000-0000-4000-8000-000000000000';
      expect((await card('zoe', unknown)).status).toBe(404);
      expect((await card('outsider', unknown)).status).toBe(403); // an outsider cannot tell
      expect((await card(null, eve.urn)).status).toBe(401);
      expect((await card('zoe', 'urn:tunako:acme:drive:file:abc')).status).toBe(404);
    });

    it('hide a draft, and the job title when the level says so', async () => {
      const d = (
        await p.post('hana', '/api/employees', {
          name: 'Draft Dan',
          email: 'dan@example.com',
          jobTitle: 'X',
          teamUrns: [dir.gestion.urn],
          startDate: '2027-03-01',
        })
      ).body;
      expect((await card('zoe', d.urn)).status).toBe(403);
      expect((await card('hana', d.urn)).status).toBe(200);
      await p.put('hana', '/api/settings/visibility', {
        contact: 'all',
        job: 'manager',
        contract: 'manager',
        emergency: 'hr',
        personal: 'hr',
      });
      expect((await card('zoe', eve.urn)).body).not.toHaveProperty('subtitle');
      expect((await card('manon', eve.urn)).body.subtitle).toBe('Accountant');
      await p.put('hana', '/api/settings/visibility', {
        contact: 'all',
        job: 'all',
        contract: 'manager',
        emergency: 'hr',
        personal: 'hr',
      });
    });

    it('describe a team and a leave request', async () => {
      const t = await card('zoe', dir.compta.urn);
      expect(t.body).toMatchObject({ type: 'team', title: 'Comptabilité', subtitle: '1 personnes' });
      expect(
        (await card('zoe', 'urn:tunako:acme:people:team:00000000-0000-4000-8000-000000000000')).status,
      ).toBe(404);
      const types = (await p.post('hana', '/api/leave-types/defaults', { ruleSet: 'fr' })).body;
      const paid = types.find((x: any) => x.name === 'Congés payés');
      const leave = await p.post('eve', '/api/leave-requests', {
        leaveTypeId: paid.id,
        startDate: '2027-01-11',
        endDate: '2027-01-12',
      });
      expect(leave.status).toBe(201);
      expect((await card('eve', leave.body.urn)).status).toBe(200);
      expect((await card('manon', leave.body.urn)).status).toBe(200);
      expect((await card('hana', leave.body.urn)).status).toBe(200);
      expect((await card('zoe', leave.body.urn)).status).toBe(403);
    });
  });
});
