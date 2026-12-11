import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hire, seedDirectory, startPeople, type TestPeople } from './helpers';

describe('imports: records first, then accounts', () => {
  let p: TestPeople;
  let dir: Awaited<ReturnType<typeof seedDirectory>>;
  let karim: any;
  let jean1: any;
  let jean2: any;
  let gil: any;

  const count = async (where = '') =>
    Number((await p.db.query(`SELECT count(*) AS n FROM employees ${where}`)).rows[0].n);
  const entra = [
    {
      sourceId: 'e-karim',
      name: 'Karim Haddad',
      email: 'KARIM@example.com',
      jobTitle: 'Accountant',
      teamNames: ['Comptabilité'],
    },
    {
      sourceId: 'e-adrien',
      name: 'Adrien Colin',
      email: 'a.colin@example.com',
      jobTitle: 'Salesman',
      teamNames: ['Commerce'],
      managerEmail: 'manon@example.com',
      startDate: '2027-01-04',
      phone: '0400000000',
    },
    {
      sourceId: 'e-maelle',
      name: 'Maëlle Roussel',
      email: 'm.roussel@example.com',
      jobTitle: 'Sales',
      teamNames: ['Commerce'],
      managerEmail: 'a.colin@example.com',
      startDate: '2027-01-04',
    },
    {
      sourceId: 'e-jean',
      name: 'Jean Dupont',
      email: 'jd@example.com',
      jobTitle: 'Clerk',
      teamNames: ['Gestion'],
    },
    { sourceId: 'e-shared', name: 'Boîte partagée', jobTitle: 'Mailbox' },
  ];

  beforeAll(async () => {
    p = await startPeople();
    await p.seedOrg(['alice', 'hana', 'manon', 'zoe'], { admin: ['alice'], hr: ['hana'] });
    dir = await seedDirectory(p);
    const manon = await hire(
      p,
      {
        name: 'Manon Chef',
        email: 'manon@example.com',
        jobTitle: 'Head',
        teamUrns: [dir.gestion.urn],
        startDate: '2020-01-01',
      },
      'manon',
    );
    karim = await hire(
      p,
      {
        name: 'Karim Haddad',
        email: 'karim@example.com',
        jobTitle: 'Accountant',
        teamUrns: [dir.compta.urn],
        managerId: manon.id,
        startDate: '2026-03-02',
      },
      'karim',
    );
    jean1 = await hire(
      p,
      {
        name: 'Jean Dupont',
        email: 'jean.dupont@example.com',
        jobTitle: 'Clerk',
        teamUrns: [dir.gestion.urn],
        startDate: '2024-03-02',
      },
      'jean1',
    );
    jean2 = await hire(
      p,
      {
        name: 'Jean Dupont',
        email: 'jean.d2@example.com',
        jobTitle: 'Driver',
        teamUrns: [dir.gestion.urn],
        startDate: '2025-03-02',
      },
      'jean2',
    );
    gil = await hire(
      p,
      {
        name: 'Gilbert Vasseur',
        email: 'gil@example.com',
        jobTitle: 'Accountant',
        teamUrns: [dir.compta.urn],
        startDate: '2025-03-02',
      },
      'gil',
    );
  });
  afterAll(() => p?.stop());

  it('previews without writing: create, update, skip, error, and the ambiguous ones with their candidates', async () => {
    const before = await count();
    const res = await p.post('hana', '/api/imports', { source: 'entra', records: entra });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('previewed');
    expect(res.body.counts).toEqual({ create: 2, update: 1, skip: 0, error: 2 });
    const [karimRow, adrien, maelle, jean, shared] = res.body.rows;
    expect(karimRow).toMatchObject({ action: 'update', employeeId: karim.id }); // matched by email, the source id is remembered
    expect(adrien).toMatchObject({ action: 'create', employeeId: null });
    expect(maelle).toMatchObject({ action: 'create' });
    expect(jean).toMatchObject({ action: 'error', employeeId: null });
    expect(jean.candidates.sort()).toEqual([jean1.id, jean2.id].sort());
    expect(shared.action).toBe('error'); // a shared mailbox: no email, no team
    expect(await count()).toBe(before);
    expect((await p.post('zoe', '/api/imports', { source: 'entra', records: entra })).status).toBe(403);
    expect((await p.post('hana', '/api/imports', { source: 'entra' })).status).toBe(400);
    expect((await p.get('zoe', `/api/imports/${res.body.id}`)).status).toBe(403);
  });

  it('settles an ambiguous match, then applies: records first, validated, accounts to follow, nothing twice', async () => {
    const preview = (await p.post('hana', '/api/imports', { source: 'entra', records: entra })).body;
    const rec = await p.post('hana', `/api/imports/${preview.id}/reconcile`, {
      decisions: [
        { index: 3, employeeId: jean1.id },
        { index: 4, employeeId: null },
      ],
    });
    expect(rec.status).toBe(200);
    expect(rec.body.rows[3]).toMatchObject({ action: 'update', employeeId: jean1.id });
    expect(rec.body.rows[4].action).toBe('error'); // still not creatable
    expect(
      (
        await p.post('hana', `/api/imports/${preview.id}/reconcile`, {
          decisions: [{ index: 9, employeeId: null }],
        })
      ).status,
    ).toBe(400);

    const joinedBefore = (await p.outbox('app.tunako.people.employee.joined')).length;
    const done = await p.post('hana', `/api/imports/${preview.id}/apply`);
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('applied');
    expect(done.body.report).toMatchObject({ created: 2, updated: 2, skipped: 0, accountsPending: 2 });
    expect(done.body.report.failed).toEqual([
      { index: 4, message: 'a new record needs a work email; a new record needs a team' },
    ]);

    // Two new records, validated: two joined events; the team Commerce was created with its event.
    const joined = (await p.outbox('app.tunako.people.employee.joined')).slice(joinedBefore);
    expect(joined.map((e) => e.data.name).sort()).toEqual(['Adrien Colin', 'Maëlle Roussel']);
    expect((await p.outbox('app.tunako.people.team.created')).some((e) => e.data.name === 'Commerce')).toBe(
      true,
    );
    // The new manager was created before the person who reports to them.
    const maelle = (await p.get('hana', '/api/employees?q=Roussel')).body[0];
    const adrien = (await p.get('hana', '/api/employees?q=Colin')).body[0];
    expect(maelle.managerId).toBe(adrien.id);
    expect(adrien).toMatchObject({
      status: 'validated',
      phone: '0400000000',
      managerId: (await p.get('hana', '/api/employees?q=Manon')).body[0].id,
    });
    // The update kept the person and linked the source id.
    expect(
      (await p.db.query('SELECT source_id FROM employees WHERE id = $1', [karim.id])).rows[0].source_id,
    ).toBe('e-karim');
    expect((await p.get('hana', `/api/employees/${jean1.id}`)).body.email).toBe('jd@example.com');
    expect((await p.post('hana', `/api/imports/${preview.id}/apply`)).status).toBe(409);
    expect((await p.post('hana', `/api/imports/${preview.id}/reconcile`, { decisions: [] })).status).toBe(
      409,
    );
    expect((await p.get('hana', `/api/imports/${preview.id}`)).body.report.created).toBe(2);
  });

  it('finds the same people the second time (by source id) and changes nothing: no duplicates', async () => {
    const total = await count();
    const joined = (await p.outbox('app.tunako.people.employee.joined')).length;
    const again = (await p.post('hana', '/api/imports', { source: 'entra', records: entra.slice(0, 4) }))
      .body;
    expect(again.counts).toEqual({ create: 0, update: 0, skip: 4, error: 0 });
    const applied = await p.post('hana', `/api/imports/${again.id}/apply`);
    expect(applied.body.report).toMatchObject({ created: 0, updated: 0, skipped: 4, failed: [] });
    expect(await count()).toBe(total);
    expect((await p.outbox('app.tunako.people.employee.joined')).length).toBe(joined);
  });

  it('matches by exact name when nothing else is known, and reports unknown sites and bad dates as errors', async () => {
    const res = (
      await p.post('hana', '/api/imports', {
        source: 'csv',
        records: [
          { name: ' gilbert  VASSEUR ' },
          {
            name: 'Nobody Known',
            email: 'nobody@example.com',
            jobTitle: 'X',
            teamNames: ['Gestion'],
            siteName: 'Atlantis',
          },
          {
            name: 'Bad Date',
            email: 'bad@example.com',
            jobTitle: 'X',
            teamNames: ['Gestion'],
            startDate: '2027-13-45',
          },
          { name: 'Gilbert Vasseur', email: 'other@example.com' },
        ],
      })
    ).body;
    expect(res.rows[0]).toMatchObject({ action: 'skip', employeeId: gil.id });
    expect(res.rows[1].errors).toEqual(['unknown site Atlantis']);
    expect(res.rows[2].errors).toEqual(['startDate is not a date']);
    // Same name, another address: a person has to say whether it is the same.
    expect(res.rows[3]).toMatchObject({ action: 'error', candidates: [gil.id] });
  });

  it('reads a CSV file, with the template, and a semicolon too', async () => {
    const tpl = await p.get('hana', '/api/imports/csv-template');
    expect(tpl.body.split('\n')[0]).toBe(
      'name,email,phone,jobTitle,type,teams,managerEmail,site,startDate,endDate',
    );
    const csv =
      'name;email;jobTitle;teams;startDate\r\nPaul Nouveau;paul@example.com;Clerk;Gestion;2027-02-01\r\nKarim Haddad;karim@example.com;Accountant;Comptabilité;\r\n';
    const res = await p.call('hana', 'POST', '/api/imports?source=csv', csv, { 'Content-Type': 'text/csv' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ source: 'csv', counts: { create: 1, update: 0, skip: 1, error: 0 } });
    const done = await p.post('hana', `/api/imports/${res.body.id}/apply`);
    expect(done.body.report).toMatchObject({ created: 1, skipped: 1, accountsPending: 1 });
    expect((await p.call('hana', 'POST', '/api/imports', 'x', { 'Content-Type': 'text/csv' })).status).toBe(
      400,
    );
    expect(
      (
        await p.call('hana', 'POST', '/api/imports?source=csv', 'email\nx@y.z\n', {
          'Content-Type': 'text/csv',
        })
      ).status,
    ).toBe(400);
  });
});
