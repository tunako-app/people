import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  type Absences,
  addDays,
  type Balance,
  BLOCKING,
  days,
  type Employee,
  Empty,
  ErrorLine,
  errorText,
  Field,
  fmtDay,
  fmtFull,
  fmtMoment,
  fmtShort,
  LEAVE_STATUS,
  type LeaveRequest,
  type LeaveType,
  Loading,
  Notice,
  PageHead,
  Panel,
  Pill,
  type Preview,
  today,
  useAct,
  useCaps,
  useGet,
  useMe,
  useNames,
  usePeople,
} from '../lib';

// ---- my leave ----

export function MyLeave() {
  const me = useMe();
  const allTypes = useGet<LeaveType[]>('/api/leave-types').data ?? [];
  // The leave that keeps a balance comes first: it is what people ask for most.
  const types = [...allTypes].sort((a, b) => Number(b.keepsBalance) - Number(a.keepsBalance));
  const balances = useGet<Balance[]>(me.data ? `/api/employees/${me.data.id}/balances` : null).data ?? [];
  const history = useGet<LeaveRequest[]>('/api/leave-requests?scope=mine');
  const people = usePeople();
  const [typeId, setTypeId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [halfStart, setHalfStart] = useState(false);
  const [halfEnd, setHalfEnd] = useState(false);
  const [comment, setComment] = useState('');
  const [proof, setProof] = useState('');
  const names = useNames();
  const type = types.find((t) => t.id === (typeId || types[0]?.id));
  const body = {
    leaveTypeId: type?.id,
    startDate: start,
    endDate: end,
    halfDayStart: halfStart,
    halfDayEnd: halfEnd,
    comment: comment || undefined,
    proofFileUrn: proof || undefined,
  };
  const valid = !!type && !!start && !!end && end >= start;
  const preview = useQuery({
    queryKey: ['people', 'preview', body],
    queryFn: () => people.send<Preview>('POST', '/api/leave-requests/preview', body),
    enabled: valid,
    retry: false,
  });
  const send = useAct<LeaveRequest, void>('POST', '/api/leave-requests', () => body);
  const cancel = useAct<unknown, string>(
    'POST',
    (id) => `/api/leave-requests/${id}/cancel`,
    () => ({}),
  );
  const [correcting, setCorrecting] = useState<string | null>(null);

  if (me.isPending) return <Loading />;
  if (!me.data)
    return (
      <Notice tone="warning">
        Votre compte n’a pas de fiche dans People : il n’y a pas de congés à poser.
      </Notice>
    );
  const boss = names.person(me.data.managerId);
  const paid =
    balances.find(
      (b) =>
        types.find((t) => t.id === b.leaveTypeId)?.ruleSet === 'fr' &&
        types.find((t) => t.id === b.leaveTypeId)?.accrualRules.some((r) => r.frequency === 'monthly'),
    ) ?? balances[0];
  const paidType = types.find((t) => t.id === paid?.leaveTypeId);
  const others = balances.filter((b) => b !== paid);
  const chosenBalance = balances.find((b) => b.leaveTypeId === type?.id);
  const p = preview.data;
  const blocking = p?.blocking ?? [];
  const closest = p?.teamLoad.filter((l) => l.absent > 0) ?? [];

  return (
    <>
      <PageHead
        title="Mes congés"
        sub={`${me.data.name}${boss ? ` · manager ${boss.name}` : ''}`}
        actions={
          <Link className="tk-btn" to="/leave/calendar">
            Calendrier d’équipe
          </Link>
        }
      />
      <div className="pp-grid pp-grid--stats" style={{ marginBottom: 24 }}>
        <div className="pp-stat">
          <span>{paidType?.name ?? 'Congés payés'} disponibles</span>
          <strong>{paid ? days(paid.balance) : '–'}</strong>
          <span>{paidType?.counting === 'mon-sat' ? 'jours ouvrables' : 'jours ouvrés'}</span>
        </div>
        <div className="pp-stat">
          <span>Acquis, pris, en attente</span>
          <strong>{paid ? `${paid.accrued} · ${paid.taken} · ${paid.pending}` : '–'}</strong>
          <span>{paid?.expiresOn ? `report perdu le ${fmtDay(paid.expiresOn)}` : ' '}</span>
        </div>
        {others.slice(0, 2).map((b) => (
          <div className="pp-stat" key={b.leaveTypeId}>
            <span>{types.find((t) => t.id === b.leaveTypeId)?.name}</span>
            <strong>{days(b.balance)}</strong>
            <span>
              acquis {b.accrued}, pris {b.taken}
            </span>
          </div>
        ))}
      </div>
      <div className="pp-grid pp-grid--2">
        <div>
          <Panel title="Poser un congé">
            <form
              className="pp-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid && blocking.length === 0)
                  send.mutate(undefined, {
                    onSuccess: () => {
                      setStart('');
                      setEnd('');
                      setComment('');
                      setProof('');
                    },
                  });
              }}
            >
              <Field label="Type de congé">
                <select value={type?.id ?? ''} onChange={(e) => setTypeId(e.target.value)}>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Du">
                <input
                  type="date"
                  required
                  value={start}
                  min={today()}
                  onChange={(e) => {
                    setStart(e.target.value);
                    if (!end || end < e.target.value) setEnd(e.target.value);
                  }}
                />
              </Field>
              <Field label="Au (inclus)">
                <input
                  type="date"
                  required
                  value={end}
                  min={start || today()}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </Field>
              {type?.unit === 'half-day' ? (
                <div className="pp-field--wide pp-btn-row">
                  <label className="pp-check">
                    <input
                      type="checkbox"
                      checked={halfStart}
                      onChange={(e) => setHalfStart(e.target.checked)}
                    />
                    Première journée : après-midi seulement
                  </label>
                  <label className="pp-check">
                    <input type="checkbox" checked={halfEnd} onChange={(e) => setHalfEnd(e.target.checked)} />
                    Dernière journée : matin seulement
                  </label>
                </div>
              ) : null}
              {type?.requiresProof ? (
                <Field label="Justificatif (fichier Drive, URN)" wide>
                  <input
                    value={proof}
                    onChange={(e) => setProof(e.target.value)}
                    placeholder="urn:tunako:…:drive:file:…"
                  />
                </Field>
              ) : null}
              <Field label={boss ? `Commentaire pour ${boss.name}` : 'Commentaire'} wide>
                <textarea value={comment} onChange={(e) => setComment(e.target.value)} />
              </Field>
              <div className="pp-field--wide">
                {valid && p ? (
                  <ul
                    className="pp-list-reset pp-notice"
                    style={{ background: 'var(--sunken)', color: 'var(--foreground)' }}
                    aria-live="polite"
                  >
                    <li>
                      {p.days > 0 ? '✓' : '⚠'}{' '}
                      <strong>
                        {days(p.days)} {type?.counting === 'mon-sat' ? 'ouvrables' : 'ouvrés'}
                      </strong>
                    </li>
                    {p.balanceAfter !== null ? (
                      <li>
                        {p.balanceAfter >= 0 ? '✓' : '⚠'} Solde après la demande :{' '}
                        <strong>{days(p.balanceAfter)}</strong>
                        {chosenBalance ? ` (avant : ${days(chosenBalance.balance)})` : ''}
                      </li>
                    ) : null}
                    <li>
                      {p.overlaps.length
                        ? '⚠ Chevauchement avec un de vos congés'
                        : '✓ Aucun chevauchement avec vos autres congés'}
                    </li>
                    {closest.length ? (
                      <li>
                        ⚠ {Math.max(...closest.map((l) => l.absent))} collègue(s) déjà absent(s) sur{' '}
                        {closest.length} jour(s) de l’équipe de {p.teamLoad[0]?.teamSize} personnes
                      </li>
                    ) : null}
                    {blocking.map((b) => (
                      <li key={b} className="tk-error">
                        ⚠ {BLOCKING[b]}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {preview.error ? (
                  <p className="tk-error" role="alert">
                    {errorText(preview.error)}
                  </p>
                ) : null}
              </div>
              <div className="pp-btn-row pp-field--wide">
                <button
                  type="submit"
                  className="tk-btn tk-btn--primary"
                  disabled={!valid || blocking.length > 0 || send.isPending || preview.isPending}
                >
                  {boss ? `Envoyer à ${boss.name}` : 'Envoyer'}
                </button>
                <button
                  type="reset"
                  className="tk-btn"
                  onClick={() => {
                    setStart('');
                    setEnd('');
                    setComment('');
                  }}
                >
                  Annuler
                </button>
              </div>
              <ErrorLine error={send.error} />
              {send.isSuccess ? <Notice tone="success">Demande envoyée.</Notice> : null}
            </form>
          </Panel>
        </div>
        <div>
          <Panel title="Historique">
            <div className="pp-panel__body--flush">
              <table className="pp-table">
                <thead>
                  <tr>
                    <th>Dates</th>
                    <th>Type</th>
                    <th>Durée</th>
                    <th>Statut</th>
                  </tr>
                </thead>
                <tbody>
                  {(history.data ?? []).map((r) => {
                    const [label, tone] = LEAVE_STATUS[r.status];
                    const started = r.startDate <= today();
                    return (
                      <tr key={r.id}>
                        <td>
                          {fmtDay(r.startDate)} au {fmtDay(r.endDate)}
                        </td>
                        <td>{types.find((t) => t.id === r.leaveTypeId)?.name}</td>
                        <td>{days(r.days)}</td>
                        <td>
                          <Pill tone={tone}>{label}</Pill>
                          {r.decisionReason ? <div className="pp-note">{r.decisionReason}</div> : null}
                          {['pending', 'approved'].includes(r.status) && !started ? (
                            <div>
                              <button
                                type="button"
                                className="tk-btn tk-btn--small"
                                onClick={() => cancel.mutate(r.id)}
                              >
                                Annuler
                              </button>
                            </div>
                          ) : null}
                          {r.status === 'approved' && started ? (
                            <div>
                              <button
                                type="button"
                                className="tk-btn tk-btn--small"
                                onClick={() => setCorrecting(r.id)}
                              >
                                Corriger
                              </button>
                            </div>
                          ) : null}
                          {correcting === r.id ? (
                            <Correction request={r} onDone={() => setCorrecting(null)} />
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {history.data?.length === 0 ? <Empty>Aucune demande pour l’instant.</Empty> : null}
            </div>
            <ErrorLine error={cancel.error} />
          </Panel>
          <Panel title={`Règles appliquées${paidType?.ruleSet === 'fr' ? ' (France)' : ''}`}>
            {paidType?.ruleSet === 'fr' ? (
              <ul>
                <li>Acquisition de 2,5 jours ouvrables par mois, soit 30 jours par an.</li>
                <li>Décompte en jours ouvrables : du lundi au samedi, hors jours fériés.</li>
                <li>Année de congés du 1er juin au 31 mai.</li>
              </ul>
            ) : (
              <p>Règles génériques paramétrées par l’administrateur (unité, acquisition, plafond, report).</p>
            )}
            <p className="pp-note">
              Autre pays ou autre site : règles génériques.{' '}
              <Link to="/admin/settings">Voir les réglages</Link>
            </p>
          </Panel>
        </div>
      </div>
    </>
  );
}

function Correction({ request, onDone }: { request: LeaveRequest; onDone: () => void }) {
  const [s, setS] = useState(request.startDate);
  const [e, setE] = useState(request.endDate);
  const ask = useAct('POST', `/api/leave-requests/${request.id}/correction`, () => ({
    startDate: s,
    endDate: e,
  }));
  return (
    <form
      className="pp-form"
      onSubmit={(ev) => {
        ev.preventDefault();
        ask.mutate(undefined, { onSuccess: onDone });
      }}
    >
      <Field label="Du">
        <input type="date" value={s} onChange={(x) => setS(x.target.value)} />
      </Field>
      <Field label="Au">
        <input type="date" value={e} onChange={(x) => setE(x.target.value)} />
      </Field>
      <button type="submit" className="tk-btn tk-btn--small">
        Demander aux RH
      </button>
      <ErrorLine error={ask.error} />
    </form>
  );
}

// ---- the team load grid, shared by the approval and the calendar ----

export function AbsenceGrid({
  from,
  to,
  people,
  absences,
  mark,
  holidays,
}: {
  from: string;
  to: string;
  people: Employee[];
  absences: Absences | undefined;
  mark?: { employeeId: string; start: string; end: string };
  holidays: Set<string>;
}) {
  const dayList = useMemo(() => {
    const out: string[] = [];
    for (let d = from; d <= to && out.length < 62; d = addDays(d, 1)) out.push(d);
    return out;
  }, [from, to]);
  const alert = new Set((absences?.alertDays ?? []).map((a) => a.date));
  const away = (id: string, d: string) =>
    absences?.items.some((a) => a.employeeId === id && a.startDate <= d && a.endDate >= d);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable scroll area for a wide table
    <div className="pp-load" role="region" aria-label="Charge de l’équipe">
      <table>
        <thead>
          <tr>
            <th scope="col">Équipe</th>
            {dayList.map((d) => {
              const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
              return (
                <th
                  key={d}
                  scope="col"
                  className={`${wd === 0 || wd === 6 || holidays.has(d) ? 'off' : ''} ${alert.has(d) ? 'alert' : ''}`}
                >
                  {new Intl.DateTimeFormat('fr-FR', {
                    timeZone: 'UTC',
                    weekday: 'short',
                    day: 'numeric',
                  }).format(new Date(`${d}T00:00:00Z`))}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id}>
              <th scope="row">{p.name}</th>
              {dayList.map((d) => {
                const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
                const off = wd === 0 || wd === 6 || holidays.has(d);
                const mine = mark && mark.employeeId === p.id && mark.start <= d && mark.end >= d;
                const a = away(p.id, d);
                return (
                  <td key={d} className={mine ? 'mine' : off ? 'off' : a ? 'away' : ''}>
                    {mine ? '●' : a ? '■' : holidays.has(d) ? 'fér.' : ''}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useHolidays(siteId: string | null | undefined, from: string, to: string) {
  const first =
    useGet<Array<{ date: string }>>(siteId ? `/api/holidays?siteId=${siteId}&year=${from.slice(0, 4)}` : null)
      .data ?? [];
  const second =
    useGet<Array<{ date: string }>>(
      siteId && to.slice(0, 4) !== from.slice(0, 4)
        ? `/api/holidays?siteId=${siteId}&year=${to.slice(0, 4)}`
        : null,
    ).data ?? [];
  return useMemo(() => new Set([...first, ...second].map((h) => h.date)), [first, second]);
}

// ---- the manager's queue ----

export function Approvals() {
  const caps = useCaps();
  const [params] = useSearchParams();
  const names = useNames();
  const types = useGet<LeaveType[]>('/api/leave-types').data ?? [];
  const list = useGet<LeaveRequest[]>(`/api/leave-requests?scope=${caps.hr ? 'all' : 'team'}`);
  const queue = (list.data ?? []).filter((r) => r.status === 'pending' || r.status === 'correction_pending');
  const [picked, setPicked] = useState<string | null>(params.get('request'));
  const current = queue.find((r) => r.id === picked) ?? queue[0];
  const person = names.person(current?.employeeId);
  const [reason, setReason] = useState('');
  const range = current
    ? { from: addDays(current.startDate, -2), to: addDays(current.endDate, 5) }
    : { from: today(), to: today() };
  const teamId = person?.teamUrn?.split(':').pop();
  const members = useGet<Employee[]>(current && teamId ? `/api/teams/${teamId}/members` : null).data ?? [];
  const absences = useGet<Absences>(
    current
      ? `/api/absences?from=${range.from}&to=${range.to}${person?.teamUrn ? `&teamUrn=${person.teamUrn}` : ''}`
      : null,
  ).data;
  const balances =
    useGet<Balance[]>(current ? `/api/employees/${current.employeeId}/balances` : null).data ?? [];
  const holidays = useHolidays(person?.siteId, range.from, range.to);
  const approve = useAct(
    'POST',
    (id: string) => `/api/leave-requests/${id}/approve`,
    () => ({}),
  );
  const refuse = useAct(
    'POST',
    (id: string) => `/api/leave-requests/${id}/refuse`,
    () => ({ reason }),
  );
  useEffect(() => setReason(''), []);
  const bal = balances.find((b) => b.leaveTypeId === current?.leaveTypeId);
  const type = types.find((t) => t.id === current?.leaveTypeId);
  const alertHere = (absences?.alertDays ?? []).filter(
    (a) => current && a.date >= current.startDate && a.date <= current.endDate,
  );

  return (
    <>
      <PageHead
        title="Validation des congés"
        sub={`${queue.length} demande${queue.length > 1 ? 's' : ''} en attente`}
      />
      {list.isPending ? <Loading /> : null}
      {!list.isPending && queue.length === 0 ? (
        <Notice tone="success">Rien à valider pour l’instant.</Notice>
      ) : null}
      <div className="pp-grid" style={{ gridTemplateColumns: 'minmax(260px, 1fr) 2fr', alignItems: 'start' }}>
        <Panel title="À valider">
          <div className="pp-queue">
            {queue.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={current?.id === r.id}
                onClick={() => setPicked(r.id)}
              >
                <span>
                  <strong>{names.person(r.employeeId)?.name ?? 'Employé'}</strong>
                  <br />
                  <small>
                    {types.find((t) => t.id === r.leaveTypeId)?.name}, {days(r.days)} · {fmtDay(r.startDate)}{' '}
                    au {fmtDay(r.endDate)}
                  </small>
                </span>
                <Pill tone={r.status === 'correction_pending' ? 'warning' : 'info'}>
                  {r.status === 'correction_pending' ? 'Correction' : 'Nouveau'}
                </Pill>
              </button>
            ))}
          </div>
        </Panel>
        {current ? (
          <Panel title={`Demande de ${person?.name ?? 'cette personne'}`}>
            <dl className="pp-kv">
              <div>
                <dt>Type</dt>
                <dd>
                  {type?.name}
                  {type ? `, ${type.counting === 'mon-sat' ? 'jours ouvrables' : 'jours ouvrés'}` : ''}
                </dd>
              </div>
              <div>
                <dt>Dates</dt>
                <dd>
                  Du {fmtShort(current.startDate)} au {fmtShort(current.endDate)}
                </dd>
              </div>
              {current.correction ? (
                <div>
                  <dt>Nouvelles dates</dt>
                  <dd>
                    Du {fmtShort(current.correction.startDate)} au {fmtShort(current.correction.endDate)}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Durée</dt>
                <dd>{days(current.days)}</dd>
              </div>
              {bal && type?.keepsBalance ? (
                <div>
                  <dt>Solde</dt>
                  <dd>
                    {days(bal.balance + current.days)} avant, {days(bal.balance)} après
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Commentaire</dt>
                <dd>{current.comment}</dd>
              </div>
              <div>
                <dt>Envoyée</dt>
                <dd>{fmtMoment(current.createdAt)}</dd>
              </div>
            </dl>
            <h3 style={{ margin: '20px 0 8px' }}>Charge de l’équipe pendant la période</h3>
            <AbsenceGrid
              from={range.from}
              to={range.to}
              people={members.length ? members : person ? [person] : []}
              absences={absences}
              mark={{ employeeId: current.employeeId, start: current.startDate, end: current.endDate }}
              holidays={holidays}
            />
            <p className="pp-note">
              ● demande à valider (ambre) · ■ congé déjà approuvé (bleu) · fond gris : week-end et jour férié
            </p>
            {alertHere.length ? (
              <Notice tone="warning">
                Le {alertHere.map((a) => fmtDay(a.date)).join(', ')} : {alertHere[0].absent} personne(s) sur{' '}
                {alertHere[0].teamSize} sont déjà absentes : le seuil d’alerte de l’équipe est atteint.
              </Notice>
            ) : null}
            <Field label="Motif du refus, seulement si vous refusez">
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <div className="pp-btn-row" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={approve.isPending}
                onClick={() => approve.mutate(current.id)}
              >
                Approuver
              </button>
              <button
                type="button"
                className="tk-btn"
                disabled={refuse.isPending}
                onClick={() => refuse.mutate(current.id)}
              >
                Refuser
              </button>
            </div>
            <ErrorLine error={approve.error ?? refuse.error} />
            <p className="pp-note">
              À l’approbation : le solde est mis à jour, l’absence apparaît dans le calendrier Mail de la
              personne et sa réponse automatique s’active.
            </p>
          </Panel>
        ) : null}
      </div>
      <Notice>
        <strong>Où valider.</strong> La validation est aussi possible depuis Home (bloc responsable) et depuis
        l’appli mobile, en un geste, avec la charge de l’équipe en dessous.
      </Notice>
    </>
  );
}

// ---- the team calendar ----

export function Calendar() {
  const names = useNames();
  const [month, setMonth] = useState(today().slice(0, 7));
  const [team, setTeam] = useState('');
  const [site, setSite] = useState('');
  const from = `${month}-01`;
  const to = addDays(
    `${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 7)}-01`,
    -1,
  );
  const absences = useGet<Absences>(
    `/api/absences?from=${from}&to=${to}${team ? `&teamUrn=${team}` : ''}${site ? `&siteId=${site}` : ''}`,
  );
  const first = names.sites.find((s) => s.id === site) ?? names.sites[0];
  const holidays = useHolidays(first?.id, from, to);
  const people = names.employees.filter(
    (e) =>
      (e.status === 'active' || e.status === 'validated') &&
      (!team || e.teamUrns?.includes(team)) &&
      (!site || e.siteId === site),
  );
  const shift = (n: number) =>
    setMonth(
      new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1))
        .toISOString()
        .slice(0, 7),
    );
  const label = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(
    new Date(`${from}T00:00:00Z`),
  );
  const away = absences.data?.items ?? [];
  return (
    <>
      <PageHead
        title="Calendrier d’équipe"
        sub={`Absences approuvées, ${label}`}
        actions={
          <Link className="tk-btn" to="/leave">
            Mes congés
          </Link>
        }
      />
      <div className="pp-filters" style={{ gridTemplateColumns: 'auto 1fr 1fr auto' }}>
        <button type="button" className="tk-btn" onClick={() => shift(-1)} aria-label="Mois précédent">
          ←
        </button>
        <Field label="Équipe">
          <select value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">Toutes les équipes</option>
            {names.teams.map((t) => (
              <option key={t.id} value={t.urn}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Site">
          <select value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">Tous les sites</option>
            {names.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <button type="button" className="tk-btn" onClick={() => shift(1)} aria-label="Mois suivant">
          →
        </button>
      </div>
      {absences.isPending ? <Loading /> : null}
      {(absences.data?.alertDays ?? []).length ? (
        <Notice tone="warning">
          Seuil d’alerte atteint :{' '}
          {absences.data?.alertDays
            .map((a) => `${fmtDay(a.date)} (${a.absent} sur ${a.teamSize})`)
            .join(', ')}
          .
        </Notice>
      ) : null}
      <div className="pp-hide-mobile">
        <Panel>
          <AbsenceGrid from={from} to={to} people={people} absences={absences.data} holidays={holidays} />
        </Panel>
      </div>
      <div className="pp-detail">
        <Panel title="Absences du mois">
          {away.length === 0 ? <Empty>Personne n’est absent.</Empty> : null}
          {away.map((a) => (
            <div className="pp-line" key={`${a.employeeId}${a.startDate}`}>
              <div className="pp-line__main">
                <strong>{a.name}</strong>
                <span>
                  {fmtDay(a.startDate)} au {fmtDay(a.endDate)}
                </span>
              </div>
            </div>
          ))}
        </Panel>
      </div>
      <p className="pp-note">
        ■ absent · fond gris : week-end et jour férié{first ? ` (${first.name})` : ''} · {fmtFull(from)}
      </p>
    </>
  );
}
