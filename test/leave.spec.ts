import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hire, seedDirectory, startPeople, type TestPeople } from './helpers';

describe('leave', () => {
  let p: TestPeople;
  let dir: Awaited<ReturnType<typeof seedDirectory>>;
  let boss: any;
  let karim: any;
  let gil: any;
  let types: Record<string, any>;

  beforeAll(async () => {
    p = await startPeople();
    await p.seedOrg(['alice', 'hana', 'manon', 'karim', 'gil', 'zoe'], { admin: ['alice'], hr: ['hana'] });
    dir = await seedDirectory(p);
    const added = await p.post('hana', '/api/leave-types/defaults', { ruleSet: 'fr' });
    types = Object.fromEntries(added.body.map((t: any) => [t.name, t]));
    boss = await hire(
      p,
      {
        name: 'Manon Chef',
        email: 'manon@example.com',
        jobTitle: 'Head',
        teamUrns: [dir.compta.urn],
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
        managerId: boss.id,
        startDate: '2026-06-01',
        siteId: dir.site.id,
      },
      'karim',
    );
    gil = await hire(
      p,
      {
        name: 'Gilbert Vasseur',
        email: 'gil@example.com',
        jobTitle: 'Accountant',
        teamUrns: [dir.compta.urn],
        managerId: boss.id,
        startDate: '2026-01-05',
        siteId: dir.site.id,
      },
      'gil',
    );
    await p.patch('hana', `/api/teams/${dir.compta.id}`, { absenceAlertPercent: 40 });
  });
  afterAll(() => p?.stop());

  const cp = () => types['Congés payés'];
  const balance = async (user: string, id: string) =>
    (await p.get(user, `/api/employees/${id}/balances`)).body.find((b: any) => b.leaveTypeId === cp().id);
  const ask = (user: string, body: object) =>
    p.post(user, '/api/leave-requests', { leaveTypeId: cp().id, ...body });

  it('delivers the French types and adding them again changes nothing', async () => {
    expect(Object.keys(types).sort()).toEqual(
      [
        'Congé spécial : décès',
        'Congé spécial : mariage',
        'Congé spécial : naissance',
        'Congés payés',
        'Maladie',
        'RTT',
        'Sans solde',
      ].sort(),
    );
    expect(cp()).toMatchObject({ unit: 'half-day', counting: 'mon-sat', ruleSet: 'fr', keepsBalance: true });
    expect(cp().accrualRules[0]).toMatchObject({
      frequency: 'monthly',
      amount: 2.5,
      cap: 30,
      periodStartsOn: '06-01',
    });
    const again = await p.post('hana', '/api/leave-types/defaults', { ruleSet: 'fr' });
    expect(again.body).toHaveLength(7);
    expect((await p.post('zoe', '/api/leave-types/defaults', { ruleSet: 'fr' })).status).toBe(403);
  });

  it('computes the French public holidays of a site, Easter Monday, Ascension and Whit Monday included', async () => {
    const list = await p.get('zoe', `/api/holidays?siteId=${dir.site.id}&year=2026`);
    expect(list.body).toHaveLength(11);
    expect(list.body.find((h: any) => h.name === 'Ascension').date).toBe('2026-05-14');
    const extra = await p.post('hana', '/api/holidays', {
      siteId: dir.site.id,
      date: '2026-12-24',
      name: 'Company day',
    });
    expect(extra.status).toBe(201);
    expect(
      (await p.post('hana', '/api/holidays', { siteId: dir.site.id, date: '2026-12-24', name: 'Again' }))
        .status,
    ).toBe(409);
    expect((await p.del('hana', `/api/holidays/${extra.body.id}`)).status).toBe(204);
    const imported = await p.post('hana', '/api/holidays/import', {
      siteId: dir.site.id,
      year: 2027,
      country: 'FR',
    });
    expect(imported.body).toHaveLength(11);
    expect(imported.body.find((h: any) => h.name === 'Lundi de Pâques').date).toBe('2027-03-29');
  });

  it('accrues 2.5 working days a month from the 1st of June (6 months over: 15 days)', async () => {
    expect(await balance('karim', karim.id)).toMatchObject({
      accrued: 15,
      taken: 0,
      pending: 0,
      balance: 15,
    });
    // Twice does not accrue twice.
    expect(await balance('manon', karim.id)).toMatchObject({ accrued: 15, balance: 15 });
    const movements = (
      await p.get('karim', `/api/employees/${karim.id}/balances/movements?leaveTypeId=${cp().id}`)
    ).body;
    expect(movements).toHaveLength(6);
    expect(movements.every((m: any) => m.reason === 'accrual' && m.days === 2.5)).toBe(true);
    expect((await p.get('zoe', `/api/employees/${karim.id}/balances`)).status).toBe(403);
    expect((await p.get('hana', `/api/employees/${karim.id}/balances`)).status).toBe(200);
  });

  it('previews the days, the balance after, the overlaps and the team load', async () => {
    const pre = await p.post('karim', '/api/leave-requests/preview', {
      leaveTypeId: cp().id,
      startDate: '2026-12-21',
      endDate: '2026-12-24',
      comment: 'year end',
    });
    expect(pre.status).toBe(200);
    expect(pre.body).toMatchObject({ days: 4, balanceAfter: 11, overlaps: [], blocking: [] });
    expect(pre.body.teamLoad).toHaveLength(4);
    expect(pre.body.teamLoad[0]).toEqual({ date: '2026-12-21', absent: 0, teamSize: 3 });
    // The 25th is a holiday, the Saturday counts for jours ouvrables.
    const sat = await p.post('karim', '/api/leave-requests/preview', {
      leaveTypeId: cp().id,
      startDate: '2026-12-21',
      endDate: '2026-12-26',
    });
    expect(sat.body.days).toBe(5);
    const half = await p.post('karim', '/api/leave-requests/preview', {
      leaveTypeId: cp().id,
      startDate: '2026-12-21',
      endDate: '2026-12-22',
      halfDayStart: true,
      halfDayEnd: true,
    });
    expect(half.body.days).toBe(1);
    const sunday = await p.post('karim', '/api/leave-requests/preview', {
      leaveTypeId: cp().id,
      startDate: '2026-12-27',
      endDate: '2026-12-27',
    });
    expect(sunday.body.blocking).toEqual(['no-working-day']);
    const long = await p.post('karim', '/api/leave-requests/preview', {
      leaveTypeId: cp().id,
      startDate: '2027-01-04',
      endDate: '2027-01-30',
    });
    expect(long.body.blocking).toContain('insufficient-balance');
    expect(
      (
        await p.post('zoe', '/api/leave-requests/preview', {
          employeeId: karim.id,
          leaveTypeId: cp().id,
          startDate: '2026-12-21',
          endDate: '2026-12-22',
        })
      ).status,
    ).toBe(403);
  });

  it('sends a request to the manager, who approves it: balance, event, tuples and the To do list follow', async () => {
    const sent = await ask('karim', { startDate: '2026-12-21', endDate: '2026-12-24', comment: 'year end' });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ status: 'pending', days: 4, employeeId: karim.id });
    const id = sent.body.id;
    expect(await balance('karim', karim.id)).toMatchObject({ pending: 4, balance: 11 });

    // The blocking checks refuse an overlap.
    const clash = await ask('karim', { startDate: '2026-12-23', endDate: '2026-12-23' });
    expect(clash.status).toBe(422);
    expect(clash.body.blocking).toEqual(['overlap']);

    const todo = (await p.get('manon', '/api/todo')).body;
    const item = todo.items.find((i: any) => i.urn === sent.body.urn);
    // The dates in the title are read by a person: French words, never the ISO form.
    expect(item.title).toContain('du 21 décembre 2026 au 24 décembre 2026');
    expect(item.title).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(item.actions.map((a: any) => [a.id, a.method, a.path])).toEqual([
      ['approve', 'POST', `/api/leave-requests/${id}/approve`],
      ['refuse', 'POST', `/api/leave-requests/${id}/refuse`],
    ]);
    expect((await p.get('karim', '/api/todo')).body.items.some((i: any) => i.urn === sent.body.urn)).toBe(
      false,
    );

    expect((await p.post('karim', `/api/leave-requests/${id}/approve`)).status).toBe(403); // nobody approves their own
    expect((await p.post('zoe', `/api/leave-requests/${id}/approve`)).status).toBe(403);
    expect((await p.get('zoe', `/api/leave-requests/${id}`)).status).toBe(403);
    const approved = await p.post('manon', `/api/leave-requests/${id}/approve`);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'approved', decidedBy: 'manon' });
    await p.post('manon', `/api/leave-requests/${id}/approve`); // idempotent
    const events = (await p.outbox('app.tunako.people.leave.approved')).filter(
      (e) => e.subject === sent.body.urn,
    );
    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({
      startDate: '2026-12-21',
      endDate: '2026-12-24',
      days: 4,
      userId: 'karim',
      employeeUrn: karim.urn,
    });
    expect(events[0].data).not.toHaveProperty('leaveTypeId');
    expect(await balance('karim', karim.id)).toMatchObject({
      accrued: 15,
      taken: 4,
      pending: 0,
      balance: 11,
    });
    expect((await p.post('manon', `/api/leave-requests/${id}/refuse`, { reason: 'late' })).status).toBe(409);
    expect((await p.get('manon', '/api/todo')).body.items.some((i: any) => i.urn === sent.body.urn)).toBe(
      false,
    );
    expect((await p.get('hana', `/api/leave-requests/${id}`)).status).toBe(200);
    expect((await p.get('karim', `/api/leave-requests/${id}`)).status).toBe(200);
  });

  it('refuses with a reason and leaves the balance alone', async () => {
    const sent = (await ask('gil', { startDate: '2027-02-01', endDate: '2027-02-02' })).body;
    const r = await p.post('manon', `/api/leave-requests/${sent.id}/refuse`, { reason: 'inventory week' });
    expect(r.body).toMatchObject({ status: 'refused', decisionReason: 'inventory week' });
    expect(
      (await p.outbox('app.tunako.people.leave.refused')).filter((e) => e.subject === sent.urn),
    ).toHaveLength(1);
    expect((await balance('gil', gil.id)).taken).toBe(0);
  });

  it('lists requests by scope: mine, my reports, everybody (hr)', async () => {
    expect(
      (await p.get('karim', '/api/leave-requests')).body.every((r: any) => r.employeeId === karim.id),
    ).toBe(true);
    expect(
      (await p.get('manon', '/api/leave-requests?scope=team')).body.map((r: any) => r.employeeId),
    ).toEqual(expect.arrayContaining([karim.id, gil.id]));
    expect((await p.get('karim', '/api/leave-requests?scope=all')).status).toBe(403);
    expect((await p.get('hana', '/api/leave-requests?scope=all&status=approved')).body).toHaveLength(1);
  });

  it('shows a sick leave to colleagues only as an absence, approves a declared one at once and keeps the balance', async () => {
    const sick = types.Maladie;
    const proofless = await p.post('gil', '/api/leave-requests', {
      leaveTypeId: sick.id,
      startDate: '2026-12-16',
      endDate: '2026-12-17',
    });
    expect(proofless.status).toBe(422);
    expect(proofless.body.blocking).toEqual(['proof-required']);
    const declared = await p.post('hana', '/api/leave-requests', {
      employeeId: gil.id,
      leaveTypeId: sick.id,
      startDate: '2026-12-16',
      endDate: '2026-12-17',
      proofFileUrn: 'urn:tunako:acme:drive:file:note',
    });
    expect(declared.status).toBe(201);
    expect(declared.body).toMatchObject({
      status: 'approved',
      proofFileUrn: 'urn:tunako:acme:drive:file:note',
    });
    expect((await p.get('gil', `/api/leave-requests/${declared.body.id}`)).body).not.toHaveProperty(
      'proofFileUrn',
    );
    expect((await balance('gil', gil.id)).taken).toBe(0);

    const colleague = (await p.get('zoe', '/api/absences?from=2026-12-14&to=2026-12-31')).body;
    const gilItem = colleague.items.find((i: any) => i.employeeId === gil.id);
    expect(gilItem).toMatchObject({
      name: 'Gilbert Vasseur',
      startDate: '2026-12-16',
      endDate: '2026-12-17',
    });
    expect(gilItem).not.toHaveProperty('leaveTypeId');
    expect(colleague.items.find((i: any) => i.employeeId === karim.id)).not.toHaveProperty('leaveTypeId');
    const manager = (await p.get('manon', '/api/absences?from=2026-12-14&to=2026-12-31')).body;
    expect(manager.items.find((i: any) => i.employeeId === gil.id).leaveTypeId).toBe(sick.id);
  });

  it('flags the days when a team is as short as its threshold says', async () => {
    // Compta has 3 people, threshold 40%: two away is 67%, one is 33%.
    await ask('gil', { startDate: '2026-12-23', endDate: '2026-12-23' }).then((r) =>
      p.post('manon', `/api/leave-requests/${r.body.id}/approve`),
    );
    const cal = (await p.get('hana', '/api/absences?from=2026-12-21&to=2026-12-24')).body;
    expect(cal.alertDays.map((d: any) => [d.date, d.absent, d.teamSize])).toEqual([['2026-12-23', 2, 3]]);
    const preview = await p.post('manon', '/api/leave-requests/preview', {
      employeeId: karim.id,
      leaveTypeId: cp().id,
      startDate: '2026-12-23',
      endDate: '2026-12-23',
    });
    expect(preview.status).toBe(403); // a manager previews their own, not their reports'
  });

  it('cancels before the first day (days given back) and asks for a correction afterwards', async () => {
    const future = (await ask('karim', { startDate: '2027-01-04', endDate: '2027-01-05' })).body;
    await p.post('manon', `/api/leave-requests/${future.id}/approve`);
    expect((await balance('karim', karim.id)).balance).toBe(9);
    const gone = await p.post('karim', `/api/leave-requests/${future.id}/cancel`);
    expect(gone.body.status).toBe('cancelled');
    expect((await balance('karim', karim.id)).balance).toBe(11);
    expect(
      (await p.outbox('app.tunako.people.leave.cancelled')).filter((e) => e.subject === future.urn),
    ).toHaveLength(1);
    await p.post('karim', `/api/leave-requests/${future.id}/cancel`); // idempotent
    expect(
      (await p.outbox('app.tunako.people.leave.cancelled')).filter((e) => e.subject === future.urn),
    ).toHaveLength(1);

    // The leave of 21 to 24 December has not started yet; move the clock into it.
    const dec = (await p.get('karim', '/api/leave-requests?status=approved')).body.find(
      (r: any) => r.startDate === '2026-12-21',
    );
    p.clock.freeze('2026-12-22T09:00:00Z');
    expect((await p.post('karim', `/api/leave-requests/${dec.id}/cancel`)).status).toBe(409);
    const corr = await p.post('karim', `/api/leave-requests/${dec.id}/correction`, {
      startDate: '2026-12-21',
      endDate: '2026-12-22',
    });
    expect(corr.body.status).toBe('correction_pending');
    expect((await p.post('manon', `/api/leave-requests/${dec.id}/approve`)).status).toBe(403); // hr decides on a correction
    expect((await p.get('hana', '/api/todo')).body.items.some((i: any) => i.urn === dec.urn)).toBe(true);
    const fixed = await p.post('hana', `/api/leave-requests/${dec.id}/approve`);
    expect(fixed.body).toMatchObject({
      status: 'approved',
      startDate: '2026-12-21',
      endDate: '2026-12-22',
      days: 2,
    });
    expect((await balance('karim', karim.id)).balance).toBe(13);
    p.clock.freeze('2026-12-11T10:00:00Z');
  });

  it('lets hr adjust a balance by hand, with a note and a trace', async () => {
    expect(
      (
        await p.post('karim', `/api/employees/${karim.id}/balances/adjustments`, {
          leaveTypeId: cp().id,
          days: 5,
          note: 'x',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await p.post('hana', `/api/employees/${karim.id}/balances/adjustments`, {
          leaveTypeId: cp().id,
          days: 1,
        })
      ).status,
    ).toBe(400);
    const adj = await p.post('hana', `/api/employees/${karim.id}/balances/adjustments`, {
      leaveTypeId: cp().id,
      days: -1.5,
      note: 'Day off in lieu',
    });
    expect(adj.status).toBe(201);
    expect(adj.body).toMatchObject({ reason: 'adjustment', days: -1.5, note: 'Day off in lieu', by: 'hana' });
    expect((await balance('karim', karim.id)).balance).toBe(11.5);
    expect(
      (await p.get('alice', `/api/access-log?employeeId=${karim.id}`)).body.items.some(
        (i: any) => i.section === 'balance' && i.action === 'edit',
      ),
    ).toBe(true);
  });

  it('prorates the first month and carries the remainder over with the rule of the type', async () => {
    const late = await hire(
      p,
      {
        name: 'Late Joiner',
        email: 'late@example.com',
        jobTitle: 'Clerk',
        teamUrns: [dir.compta.urn],
        startDate: '2026-09-16',
      },
      'late',
    );
    p.clock.freeze('2026-12-11T10:00:00Z');
    // September: 15 of 30 days, 1.25 rounded to the half day (1.5); October and November in full.
    expect((await balance('hana', late.id)).accrued).toBe(6.5);

    // 1 June 2027: French paid leave carries nothing over (the delivered rule), the rest expires.
    p.clock.freeze('2027-06-15T10:00:00Z');
    const next = await balance('karim', karim.id);
    expect(next).toMatchObject({ accrued: 0, balance: 0 });
    const mv = (await p.get('hana', `/api/employees/${karim.id}/balances/movements?leaveTypeId=${cp().id}`))
      .body;
    expect(mv.some((m: any) => m.reason === 'expiry' && m.days === -11.5)).toBe(true);
    p.clock.freeze('2027-07-15T10:00:00Z');
    expect((await balance('karim', karim.id)).accrued).toBe(2.5);
    p.clock.freeze('2026-12-11T10:00:00Z');
  });

  it('delivers the generic leave types in French', async () => {
    const added = await p.post('hana', '/api/leave-types/defaults', { ruleSet: 'generic' });
    expect(added.status).toBe(200);
    const names = added.body.filter((t: any) => t.ruleSet === 'generic').map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(['Congés annuels', 'Congé maladie', 'Congé sans solde']));
    expect(names.join(' ')).not.toMatch(/leave/i);
  });

  it('carries days over up to the cap of a generic rule', async () => {
    const t = await p.post('hana', '/api/leave-types', {
      name: 'Annual leave',
      unit: 'day',
      counting: 'mon-fri',
      accrualRules: [
        { siteId: null, frequency: 'yearly', amount: 25, cap: 30, carryOverMax: 5, periodStartsOn: '01-01' },
      ],
    });
    expect(t.status).toBe(201);
    expect(t.body.ruleSet).toBe('generic');
    const em = await hire(
      p,
      {
        name: 'Generic Gabi',
        email: 'gabi@example.com',
        jobTitle: 'Clerk',
        teamUrns: [dir.compta.urn],
        startDate: '2026-02-02',
      },
      'gabi',
    );
    const get = async () =>
      (await p.get('hana', `/api/employees/${em.id}/balances`)).body.find(
        (b: any) => b.leaveTypeId === t.body.id,
      );
    expect(await get()).toMatchObject({ accrued: 25, balance: 25 });
    await p.post('hana', `/api/employees/${em.id}/balances/adjustments`, {
      leaveTypeId: t.body.id,
      days: -10,
      note: 'taken before People',
    });
    p.clock.freeze('2027-01-05T10:00:00Z');
    // 15 left: 5 carried, 10 lost; the new year brings 25 (30 at most).
    expect(await get()).toMatchObject({ balance: 30, accrued: 30 });
    p.clock.freeze('2026-12-11T10:00:00Z');
  });

  it('refuses to delete a type in use and accepts one nobody used', async () => {
    expect((await p.del('hana', `/api/leave-types/${cp().id}`)).status).toBe(409);
    const t = await p.post('hana', '/api/leave-types', {
      name: 'Sabbatical',
      unit: 'day',
      counting: 'mon-fri',
      keepsBalance: false,
    });
    expect((await p.del('hana', `/api/leave-types/${t.body.id}`)).status).toBe(204);
    expect(
      (await p.post('hana', '/api/leave-types', { name: 'Bad', unit: 'week', counting: 'mon-fri' })).status,
    ).toBe(400);
  });
});
