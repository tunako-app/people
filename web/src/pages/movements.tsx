import { useApps } from '@tunako/react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  APP_LABEL,
  AppName,
  Avatar,
  accountLabel,
  addDays,
  type ChecklistItem,
  Crumbs,
  daysUntil,
  type Employee,
  Empty,
  ErrorLine,
  Field,
  fmtDay,
  fmtDayLong,
  fmtMoment,
  KV,
  Loading,
  Notice,
  PageHead,
  Panel,
  Pill,
  STATUS_LABEL,
  type Step,
  type Team,
  TYPE_LABEL,
  today,
  useAct,
  useCaps,
  useGet,
  useNames,
  usePeople,
} from '../lib';
import { TeamPicker } from './directory';

const STEP_TEXT: Record<Step['status'], [string, 'success' | 'warning' | 'danger' | 'neutral']> = {
  done: ['Fait', 'success'],
  pending: ['En attente', 'warning'],
  failed: ['En erreur', 'danger'],
  'not-enabled': ['Appli non activée', 'neutral'],
};

// The word that tells which app a departure line is about (the lines are written by the server).
const LINE_WORD: Record<string, string> = {
  id: 'compte id',
  mail: 'mail',
  chat: 'canaux',
  drive: 'fichiers',
  tasks: 'tâches',
  crm: 'crm',
  expenses: 'notes de frais',
  vault: 'coffres',
  devices: 'matériel',
};

function HrOnly({ children }: { children: React.ReactNode }) {
  const caps = useCaps();
  return caps.hr ? (
    children
  ) : (
    <Notice tone="warning">Cet écran est réservé aux RH et à l’administrateur.</Notice>
  );
}

// ---- arrivals and departures, in one list ----

export function Movements() {
  const caps = useCaps();
  const nav = useNavigate();
  const [period, setPeriod] = useState(30);
  const [team, setTeam] = useState('');
  const names = useNames();
  const from = today();
  const to = addDays(from, period);
  const arrivals = useGet<Employee[]>(`/api/arrivals?from=${from}&to=${to}`);
  const departures = useGet<Employee[]>(`/api/departures?from=${from}&to=${to}`);
  const inTeam = (e: Employee) => !team || e.teamUrns?.includes(team);
  const arr = (arrivals.data ?? []).filter(inTeam);
  const dep = (departures.data ?? []).filter(inTeam);
  const toReturn = dep.filter((e) => e.equipment?.status === 'assigned');
  const [leaver, setLeaver] = useState('');

  return (
    <>
      <PageHead
        title="Arrivées et départs"
        sub={`Ce qui change dans l’entreprise du ${fmtDay(from)} au ${fmtDay(to)}`}
      />
      <div className="pp-filters" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Field label="Période">
          <select value={period} onChange={(e) => setPeriod(Number(e.target.value))}>
            {[30, 60, 90].map((n) => (
              <option key={n} value={n}>
                {n} prochains jours
              </option>
            ))}
          </select>
        </Field>
        <Field label="Équipe">
          <select value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">Toutes les équipes</option>
            {names.teams.map((t: Team) => (
              <option key={t.id} value={t.urn}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="pp-grid pp-grid--stats" style={{ marginBottom: 24 }}>
        <div className="pp-stat">
          <strong>{arr.length}</strong>
          <span>arrivées dans les {period} jours</span>
        </div>
        <div className="pp-stat">
          <strong>{dep.length}</strong>
          <span>départs dans les {period} jours</span>
        </div>
        <div className="pp-stat">
          <strong>{toReturn.length}</strong>
          <span>action à faire : matériel non restitué</span>
        </div>
        <div className="pp-stat">
          <strong>{arr.filter((e) => e.status === 'draft').length}</strong>
          <span>arrivées en brouillon à valider</span>
        </div>
      </div>
      <div className="pp-grid pp-grid--even">
        <Panel
          title="Arrivées"
          action={
            caps.hr ? (
              <Link className="tk-btn tk-btn--primary" to="/movements/new">
                Nouvelle arrivée
              </Link>
            ) : undefined
          }
        >
          {arrivals.isPending ? <Loading /> : null}
          {arr.length === 0 && !arrivals.isPending ? <Empty>Aucune arrivée dans cette période.</Empty> : null}
          {arr.map((e) => (
            <div className="pp-line" key={e.id}>
              <Avatar name={e.name} photo={e.photoUrl} size={40} />
              <div className="pp-line__main">
                <strong>
                  {caps.hr ? (
                    <Link to={`/movements/${e.id}/arrival`}>{e.name}</Link>
                  ) : (
                    <Link to={`/people/${e.id}`}>{e.name}</Link>
                  )}
                </strong>
                <span>
                  {[e.jobTitle, names.team(e.teamUrn)?.name, names.site(e.siteId)?.name]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div>{e.startDate ? fmtDay(e.startDate) : ''}</div>
                <Pill
                  tone={
                    e.status === 'draft' ? 'neutral' : accountLabel(e) === 'Compte actif' ? 'success' : 'info'
                  }
                >
                  {accountLabel(e)}
                </Pill>
              </div>
            </div>
          ))}
        </Panel>
        <Panel
          title="Départs"
          action={
            caps.hr ? (
              <span className="pp-btn-row">
                <select
                  aria-label="Personne qui part"
                  value={leaver}
                  onChange={(e) => setLeaver(e.target.value)}
                  className="pp-input"
                  style={{ width: 'auto' }}
                >
                  <option value="">Choisir une personne…</option>
                  {names.employees
                    .filter((e) => e.status === 'active' || e.status === 'validated')
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="tk-btn"
                  disabled={!leaver}
                  onClick={() => nav(`/movements/${leaver}/departure`)}
                >
                  Enregistrer un départ
                </button>
              </span>
            ) : undefined
          }
        >
          {departures.isPending ? <Loading /> : null}
          {dep.length === 0 && !departures.isPending ? <Empty>Aucun départ dans cette période.</Empty> : null}
          {dep.map((e) => (
            <div className="pp-line" key={e.id}>
              <Avatar name={e.name} photo={e.photoUrl} size={40} />
              <div className="pp-line__main">
                <strong>
                  {caps.hr ? (
                    <Link to={`/movements/${e.id}/departure`}>{e.name}</Link>
                  ) : (
                    <Link to={`/people/${e.id}`}>{e.name}</Link>
                  )}
                </strong>
                <span>
                  {[
                    e.jobTitle,
                    names.team(e.teamUrn)?.name,
                    e.type && e.type !== 'employee' ? TYPE_LABEL[e.type] : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {e.type && e.type !== 'employee' ? (
                  <div>
                    <Pill>Compte invité expire seul</Pill>
                  </div>
                ) : null}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div>{e.endDate ? fmtDay(e.endDate) : ''}</div>
                {e.equipment?.status === 'assigned' ? (
                  <Pill tone="danger">Matériel à restituer</Pill>
                ) : e.status === 'left' ? (
                  <Pill>Parti</Pill>
                ) : (
                  <Pill tone="warning">Départ planifié</Pill>
                )}
              </div>
            </div>
          ))}
        </Panel>
      </div>
      <Notice>
        <strong>Ce que fait un mouvement.</strong> Une arrivée validée crée le compte dans ID, prépare le
        dossier Drive et rattache la personne à son équipe. Un départ désactive le compte à la date et à
        l’heure de sortie.
      </Notice>
    </>
  );
}

// ---- a new arrival, in three steps ----

const ONE = { name: '', email: '', phone: '', type: 'employee', endDate: '', sponsorId: '' };
const TWO = {
  jobTitle: '',
  jobTemplateId: '',
  teamUrns: [] as string[],
  managerId: '',
  siteId: '',
  contractType: 'CDI',
  startDate: '',
  probationEndDate: '',
};

interface Template {
  id: string;
  name: string;
  tasks: unknown[];
  computerProfile: string | null;
  software: string[];
  vaults: string[];
  groupIds: string[];
}

export function NewArrival() {
  const [step, setStep] = useState(1);
  const [one, setOne] = useState(ONE);
  const [two, setTwo] = useState(TWO);
  const [computer, setComputer] = useState(false);
  const names = useNames();
  const templates = useGet<Template[]>('/api/job-templates').data ?? [];
  const { isEnabled } = useApps();
  const nav = useNavigate();
  const people = usePeople();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const tpl = templates.find((t) => t.id === two.jobTemplateId);
  const team = names.team(two.teamUrns[0]);
  const boss = names.person(two.managerId);
  const needsEnd = one.type !== 'employee';
  const oneOk =
    one.name.trim() &&
    one.email.trim() &&
    (!needsEnd || one.endDate) &&
    (one.type !== 'guest' || one.sponsorId);
  const twoOk = two.jobTitle.trim() && two.startDate && two.teamUrns.length > 0;
  const clean = (o: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(o).filter(([, v]) => v !== '' && !(Array.isArray(v) && v.length === 0)),
    );

  async function submit(validate: boolean) {
    setBusy(true);
    setError(null);
    try {
      const created = await people.send<Employee>(
        'POST',
        '/api/employees',
        clean({ ...one, ...two, needsComputer: computer }),
      );
      if (validate) await people.send('POST', `/api/employees/${created.id}/validate`);
      nav(`/movements/${created.id}/arrival`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const set1 = (k: keyof typeof ONE) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setOne({ ...one, [k]: e.target.value });
  const set2 = (k: keyof typeof TWO) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setTwo({ ...two, [k]: e.target.value });
  const doneStep = (n: number) => (step > n ? 'pp-step pp-step--done' : 'pp-step');

  const apps: Array<[string, string, string]> = [
    [
      'id',
      'Compte',
      `Compte ${one.email || 'à renseigner'} créé à la validation, activé à la date d’arrivée.${team ? ` Groupes : ${team.name}.` : ''}`,
    ],
    ['drive', 'Dossier', 'Dossier personnel, accès au dossier d’équipe et dossier RH réservé.'],
    ['mail', 'Accès', 'Boîte mail et listes de diffusion de l’équipe.'],
    ['chat', 'Accès', 'Canaux de l’équipe et du site.'],
    [
      'vault',
      'Accès',
      tpl?.vaults.length ? `Coffre personnel et coffres : ${tpl.vaults.join(', ')}.` : 'Coffre personnel.',
    ],
    [
      'devices',
      'Demande',
      computer
        ? `Demande d’un ordinateur${tpl?.computerProfile ? ` ${tpl.computerProfile}` : ''}${tpl?.software.length ? ` avec ${tpl.software.join(', ')}` : ''}.`
        : 'Aucune demande : pas d’ordinateur.',
    ],
    [
      'tasks',
      `${tpl?.tasks.length ?? 0} tâches`,
      'Checklist d’arrivée du modèle de poste, avec échéances relatives à la date d’arrivée.',
    ],
  ];

  return (
    <HrOnly>
      <Crumbs trail={[['Arrivées et départs', '/movements'], ['Nouvelle arrivée']]} />
      <PageHead
        title="Nouvelle arrivée"
        sub={`Étape ${step} sur 3 : ${['identité', 'poste et équipe', 'vérifier et valider'][step - 1]}`}
      />
      <ol className="pp-steps pp-list-reset" aria-label="Étapes">
        <li className={doneStep(1)} aria-current={step === 1 ? 'step' : undefined}>
          <b>{step > 1 ? '✓' : 1}</b>Identité
        </li>
        <li className={doneStep(2)} aria-current={step === 2 ? 'step' : undefined}>
          <b>{step > 2 ? '✓' : 2}</b>Poste et équipe
        </li>
        <li className="pp-step" aria-current={step === 3 ? 'step' : undefined}>
          <b>3</b>Matériel, accès et validation
        </li>
      </ol>
      {step === 1 ? (
        <Panel title="Identité">
          <form
            className="pp-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (oneOk) setStep(2);
            }}
          >
            <Field label="Nom complet">
              <input required value={one.name} onChange={set1('name')} />
            </Field>
            <Field label="Adresse mail professionnelle">
              <input required type="email" value={one.email} onChange={set1('email')} />
            </Field>
            <Field label="Téléphone">
              <input type="tel" value={one.phone} onChange={set1('phone')} />
            </Field>
            <Field label="Type de personne">
              <select value={one.type} onChange={set1('type')}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
            {needsEnd ? (
              <Field label="Date de fin (le compte expire seul)">
                <input required type="date" value={one.endDate} onChange={set1('endDate')} />
              </Field>
            ) : null}
            {one.type === 'guest' ? (
              <Field label="Responsable de l’invité">
                <select required value={one.sponsorId} onChange={set1('sponsorId')}>
                  <option value="">Choisir…</option>
                  {names.employees.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <div className="pp-btn-row pp-field--wide">
              <button type="submit" className="tk-btn tk-btn--primary" disabled={!oneOk}>
                Continuer
              </button>
            </div>
          </form>
        </Panel>
      ) : null}
      {step === 2 ? (
        <Panel title="Poste et équipe">
          <form
            className="pp-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (twoOk) setStep(3);
            }}
          >
            <Field label="Poste">
              <input required value={two.jobTitle} onChange={set2('jobTitle')} />
            </Field>
            <Field label="Modèle de poste">
              <select value={two.jobTemplateId} onChange={set2('jobTemplateId')}>
                <option value="">Aucun</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Manager">
              <select value={two.managerId} onChange={set2('managerId')}>
                <option value="">Aucun</option>
                {names.employees.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Site">
              <select value={two.siteId} onChange={set2('siteId')}>
                <option value="">Aucun</option>
                {names.sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Contrat">
              <input value={two.contractType} onChange={set2('contractType')} />
            </Field>
            <Field label="Date d’arrivée">
              <input required type="date" value={two.startDate} onChange={set2('startDate')} />
            </Field>
            <Field label="Fin de période d’essai">
              <input type="date" value={two.probationEndDate} onChange={set2('probationEndDate')} />
            </Field>
            <TeamPicker
              teams={names.teams}
              value={two.teamUrns}
              onChange={(v) => setTwo({ ...two, teamUrns: v })}
            />
            <div className="pp-btn-row pp-field--wide">
              <button type="submit" className="tk-btn tk-btn--primary" disabled={!twoOk}>
                Continuer
              </button>
              <button type="button" className="tk-btn" onClick={() => setStep(1)}>
                Retour à l’étape 1
              </button>
            </div>
          </form>
        </Panel>
      ) : null}
      {step === 3 ? (
        <>
          <div className="pp-grid pp-grid--even">
            <div>
              <Panel
                title="Fiche à valider"
                action={
                  <button type="button" className="tk-btn" onClick={() => setStep(1)}>
                    Modifier
                  </button>
                }
              >
                <KV
                  rows={[
                    ['Personne', one.name],
                    ['Poste', `${two.jobTitle}${tpl ? ` · modèle de poste « ${tpl.name} »` : ''}`],
                    ['Équipe', team?.name ?? ''],
                    ['Manager', boss?.name ?? ''],
                    ['Type', `${TYPE_LABEL[one.type]}${two.contractType ? ` · ${two.contractType}` : ''}`],
                    ['Date d’arrivée', fmtDayLong(two.startDate)],
                    ['Site', names.site(two.siteId)?.name ?? ''],
                  ]}
                />
                <label className="pp-check" style={{ marginTop: 12 }}>
                  <input type="checkbox" checked={computer} onChange={(e) => setComputer(e.target.checked)} />
                  Un ordinateur est nécessaire
                </label>
              </Panel>
              <Panel title="Avant de valider">
                <ul className="pp-list-reset">
                  <li>{one.email ? '✓' : '⚠'} Adresse mail renseignée</li>
                  <li>{two.teamUrns.length ? '✓' : '⚠'} Équipe choisie</li>
                  <li>{two.managerId ? '✓' : '⚠'} Manager choisi</li>
                  <li>
                    {daysUntil(two.startDate) > 7
                      ? '✓ Date d’arrivée dans plus de 7 jours : matériel à temps'
                      : '⚠ Date d’arrivée proche : le matériel peut être en retard'}
                  </li>
                </ul>
              </Panel>
            </div>
            <Panel title="Ce que la validation va créer">
              {apps
                .filter(([app]) => app === 'id' || isEnabled(app))
                .map(([app, tag, text]) => (
                  <div className="pp-line" key={app}>
                    <div className="pp-line__main">
                      <AppName app={app} />
                      <span>{text}</span>
                    </div>
                    <Pill tone="info">{tag}</Pill>
                  </div>
                ))}
            </Panel>
          </div>
          <ErrorLine error={error} />
          <div className="pp-btn-row">
            <button
              type="button"
              className="tk-btn tk-btn--primary"
              disabled={busy}
              onClick={() => submit(true)}
            >
              Valider l’arrivée
            </button>
            <button type="button" className="tk-btn" disabled={busy} onClick={() => submit(false)}>
              Enregistrer comme brouillon
            </button>
            <button type="button" className="tk-btn tk-btn--ghost" onClick={() => setStep(2)}>
              Retour à l’étape 2
            </button>
          </div>
        </>
      ) : null}
    </HrOnly>
  );
}

// ---- following an arrival ----

export function ArrivalTracking() {
  const { id = '' } = useParams();
  const e = useGet<Employee>(`/api/employees/${id}`);
  const caps = useCaps();
  const board = useGet<Step[]>(caps.hr ? `/api/employees/${id}/lifecycle?phase=arrival` : null);
  const checklist = useGet<ChecklistItem[]>(caps.hr ? `/api/employees/${id}/checklist?phase=arrival` : null);
  const names = useNames();
  const validate = useAct('POST', `/api/employees/${id}/validate`, () => ({}));
  const retry = useAct<unknown, string>(
    'POST',
    (app) => `/api/employees/${id}/lifecycle/${app}/retry`,
    () => ({ phase: 'arrival' }),
  );
  const tick = useAct<unknown, ChecklistItem>(
    'PATCH',
    (i) => `/api/employees/${id}/checklist/${i.id}`,
    (i) => ({ status: i.status === 'done' ? 'open' : 'done' }),
  );
  if (e.isPending) return <Loading />;
  if (!e.data) return <Notice tone="danger">Fiche introuvable.</Notice>;
  const emp = e.data;
  const steps = board.data ?? [];
  const ready = steps.filter((s) => s.status === 'done').length;
  const counted = steps.filter((s) => s.status !== 'not-enabled').length;
  const failed = steps.filter((s) => s.status === 'failed');
  const d = emp.startDate ? daysUntil(emp.startDate) : 0;
  return (
    <HrOnly>
      <Crumbs trail={[['Arrivées et départs', '/movements'], [emp.name]]} />
      <header className="pp-hero">
        <Avatar name={emp.name} photo={emp.photoUrl} size={64} />
        <div className="pp-hero__main">
          <h1>Arrivée de {emp.name}</h1>
          <p>
            {[
              emp.jobTitle,
              names.team(emp.teamUrn)?.name,
              names.person(emp.managerId) ? `manager ${names.person(emp.managerId)?.name}` : null,
              emp.startDate ? fmtDayLong(emp.startDate) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="pp-tags">
            <Pill tone={emp.status === 'draft' ? 'warning' : 'success'}>{STATUS_LABEL[emp.status]}</Pill>
            {emp.status !== 'draft' && emp.startDate ? (
              <Pill tone="info">{d > 0 ? `J-${d}` : d === 0 ? 'Aujourd’hui' : `J+${-d}`}</Pill>
            ) : null}
            {emp.status !== 'draft' ? (
              <Pill tone={ready === counted ? 'success' : 'warning'}>
                {ready} applis sur {counted} prêtes
              </Pill>
            ) : null}
          </div>
        </div>
        <Link className="tk-btn" to={`/people/${emp.id}`}>
          Ouvrir la fiche
        </Link>
      </header>
      {emp.status === 'draft' ? (
        <Notice tone="warning">
          Cette arrivée est un brouillon : aucun compte n’existe.{' '}
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            onClick={() => validate.mutate(undefined)}
            disabled={validate.isPending}
          >
            Valider l’arrivée
          </button>
          <ErrorLine error={validate.error} />
        </Notice>
      ) : (
        <Panel
          title="Suivi par appli"
          action={
            failed.length ? (
              <button
                type="button"
                className="tk-btn"
                onClick={() => {
                  for (const s of failed) retry.mutate(s.app);
                }}
              >
                Tout relancer
              </button>
            ) : undefined
          }
        >
          <div className="pp-panel__body--flush">
            <table className="pp-table">
              <thead>
                <tr>
                  <th>Appli</th>
                  <th>Résultat</th>
                  <th>Statut</th>
                  <th>
                    <span className="tk-sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {steps.map((s) => {
                  const [label, tone] = STEP_TEXT[s.status];
                  return (
                    <tr key={s.app}>
                      <td>
                        <AppName app={s.app} />
                      </td>
                      <td>
                        {s.status === 'failed'
                          ? s.reason
                          : s.status === 'done'
                            ? 'Terminé.'
                            : s.status === 'not-enabled'
                              ? 'Appli non activée : l’étape est ignorée.'
                              : 'En attente du retour de l’appli.'}
                        {s.updatedAt ? <div className="pp-note">{fmtMoment(s.updatedAt)}</div> : null}
                      </td>
                      <td>
                        <Pill tone={tone}>{label}</Pill>
                      </td>
                      <td>
                        {s.status === 'failed' ? (
                          <button type="button" className="tk-btn" onClick={() => retry.mutate(s.app)}>
                            Relancer
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ErrorLine error={retry.error} />
        </Panel>
      )}
      <div className="pp-grid pp-grid--even">
        <Panel title="Checklist d’arrivée">
          {(checklist.data ?? []).length === 0 ? (
            <Empty>Pas de tâche : le modèle de poste n’en prévoit pas.</Empty>
          ) : null}
          {(checklist.data ?? []).map((i) => (
            <div className="pp-line" key={i.id}>
              <input
                type="checkbox"
                aria-label={i.title}
                checked={i.status === 'done'}
                onChange={() => tick.mutate(i)}
                style={{ width: 20, height: 20, marginTop: 2 }}
              />
              <div className="pp-line__main">
                <strong>{i.title}</strong>
                <span>
                  {
                    { manager: 'Manager', it: 'IT', hr: 'RH', employee: 'La personne', person: 'Désigné' }[
                      i.assignee
                    ]
                  }{' '}
                  · {fmtDay(i.dueOn)}
                </span>
              </div>
            </div>
          ))}
        </Panel>
        <Panel title="Contrat et matériel">
          <KV
            rows={[
              [
                'Contrat à signer',
                emp.contractDocument?.status === 'signed' ? (
                  <Pill key="c" tone="success">
                    Signé
                  </Pill>
                ) : emp.contractDocument?.status === 'sent' ? (
                  <Pill key="c" tone="info">
                    Envoyé en signature
                  </Pill>
                ) : (
                  <Pill key="c">Pas encore envoyé</Pill>
                ),
              ],
              ['Ordinateur', emp.needsComputer ? 'Demandé' : 'Non'],
              ['Dossier d’accueil', emp.welcomeFolderUrn ? 'Créé' : 'En attente de Drive'],
              ['Dossier RH', emp.hrFolderUrn ? 'Créé' : 'En attente de Drive'],
            ]}
          />
        </Panel>
      </div>
    </HrOnly>
  );
}

// ---- a departure ----

const toLocal = (iso?: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16) : '');

export function DeparturePage() {
  const { id = '' } = useParams();
  const e = useGet<Employee>(`/api/employees/${id}`);
  const caps = useCaps();
  const names = useNames();
  const board = useGet<Step[]>(caps.hr ? `/api/employees/${id}/lifecycle?phase=departure` : null);
  const checklist = useGet<ChecklistItem[]>(
    caps.hr ? `/api/employees/${id}/checklist?phase=departure` : null,
  );
  const secrets = useGet<Array<{ id: string; title: string; status: string }>>(
    caps.hr ? `/api/employees/${id}/secrets-to-renew` : null,
  );
  const [when, setWhen] = useState('');
  const [reason, setReason] = useState('');
  const [succ, setSucc] = useState<Record<string, string>>({});
  const [confirmation, setConfirmation] = useState('');
  const [nowReason, setNowReason] = useState('');
  const [override, setOverride] = useState(false);
  const whenValue = when || toLocal(`${e.data?.endDate ?? addDays(today(), 14)}T17:00:00Z`);
  const record = useAct('POST', `/api/employees/${id}/leave`, () => ({
    endsAt: new Date(whenValue).toISOString(),
    reason: reason || undefined,
    successors: Object.fromEntries(Object.entries(succ).filter(([, v]) => v)),
  }));
  const cut = useAct('POST', `/api/employees/${id}/leave-now`, () => ({ confirmation, reason: nowReason }));
  const close = useAct('POST', `/api/employees/${id}/close-departure`, () => ({ override }));
  const tick = useAct<unknown, ChecklistItem>(
    'PATCH',
    (i) => `/api/employees/${id}/checklist/${i.id}`,
    (i) => ({ status: i.status === 'done' ? 'open' : 'done' }),
  );
  const renew = useAct<unknown, { id: string; status: string }>(
    'PATCH',
    (s) => `/api/employees/${id}/secrets-to-renew/${s.id}`,
    (s) => ({ status: s.status === 'renewed' ? 'to_renew' : 'renewed' }),
  );
  const members =
    useGet<Employee[]>(e.data?.teamUrn ? `/api/teams/${e.data.teamUrn.split(':').pop()}/members` : null)
      .data ?? [];
  if (e.isPending) return <Loading />;
  if (!e.data) return <Notice tone="danger">Fiche introuvable.</Notice>;
  const emp = e.data;
  const planned = emp.endDate && emp.status !== 'draft';
  const steps = new Map((board.data ?? []).map((s) => [s.app, s]));
  const team = names.team(emp.teamUrn);
  const accounts = names.employees.filter((p) => p.userId && p.id !== emp.id);

  return (
    <HrOnly>
      <Crumbs trail={[['Arrivées et départs', '/movements'], [emp.name]]} />
      <header className="pp-hero">
        <Avatar name={emp.name} photo={emp.photoUrl} size={64} />
        <div className="pp-hero__main">
          <h1>Départ de {emp.name}</h1>
          <p>
            {[
              emp.jobTitle,
              team?.name,
              names.person(emp.managerId) ? `manager ${names.person(emp.managerId)?.name}` : null,
              emp.endDate ? `sortie le ${fmtDayLong(emp.endDate)}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="pp-tags">
            {planned ? (
              <Pill tone={emp.status === 'left' ? 'neutral' : 'warning'}>
                {emp.status === 'left' ? 'Parti' : 'Départ planifié'}
              </Pill>
            ) : (
              <Pill>Pas de départ enregistré</Pill>
            )}
            {emp.equipment?.status === 'assigned' ? <Pill tone="danger">Matériel non restitué</Pill> : null}
            {emp.departureClosedAt ? (
              <Pill tone="success">Départ clôturé</Pill>
            ) : planned ? (
              <Pill>Clôture {emp.equipment?.status === 'assigned' ? 'bloquée' : 'possible'}</Pill>
            ) : null}
          </div>
        </div>
      </header>
      <div className="pp-grid pp-grid--2">
        <div>
          <Panel title="Sortie planifiée">
            <form
              className="pp-form"
              onSubmit={(ev) => {
                ev.preventDefault();
                record.mutate(undefined);
              }}
            >
              <Field label="Date et heure de sortie">
                <input
                  required
                  type="datetime-local"
                  value={whenValue}
                  onChange={(ev) => setWhen(ev.target.value)}
                />
              </Field>
              <Field label="Motif">
                <input
                  value={reason}
                  onChange={(ev) => setReason(ev.target.value)}
                  placeholder="Démission, fin de mission…"
                />
              </Field>
              {(['drive', 'tasks', 'crm'] as const).map((app) => (
                <Field key={app} label={`Successeur ${APP_LABEL[app]}`}>
                  <select
                    value={succ[app] ?? ''}
                    onChange={(ev) => setSucc({ ...succ, [app]: ev.target.value })}
                  >
                    <option value="">Le manager par défaut</option>
                    {accounts.map((p) => (
                      <option key={p.id} value={p.userId ?? ''}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
              <div className="pp-btn-row pp-field--wide">
                <button type="submit" className="tk-btn tk-btn--primary" disabled={record.isPending}>
                  {planned ? 'Modifier la sortie' : 'Enregistrer le départ'}
                </button>
              </div>
              <ErrorLine error={record.error} />
            </form>
            <p className="pp-note">
              Le compte ID est désactivé à l’heure de sortie ; les sessions ouvertes sont révoquées à ce
              moment.
            </p>
          </Panel>
          <Panel title="Checklist de départ par appli">
            {(checklist.data ?? []).length === 0 ? (
              <Empty>Enregistrez le départ pour créer la checklist.</Empty>
            ) : null}
            {(checklist.data ?? []).map((i) => {
              const s = [...steps.values()].find((x) =>
                i.title.toLowerCase().includes(LINE_WORD[x.app] ?? '\u0000'),
              );
              return (
                <div className="pp-line" key={i.id}>
                  <input
                    type="checkbox"
                    aria-label={i.title}
                    checked={i.status === 'done'}
                    onChange={() => tick.mutate(i)}
                    style={{ width: 20, height: 20, marginTop: 2 }}
                  />
                  <div className="pp-line__main">
                    <strong>{i.title}</strong>
                    <span>
                      {
                        {
                          manager: 'Manager',
                          it: 'IT',
                          hr: 'RH',
                          employee: 'La personne',
                          person: 'Désigné',
                        }[i.assignee]
                      }{' '}
                      · {fmtDay(i.dueOn)}
                    </span>
                  </div>
                  {s ? (
                    <Pill tone={STEP_TEXT[s.status][1]}>{STEP_TEXT[s.status][0]}</Pill>
                  ) : i.status === 'done' ? (
                    <Pill tone="success">Fait</Pill>
                  ) : (
                    <Pill tone="warning">À faire</Pill>
                  )}
                </div>
              );
            })}
          </Panel>
          <Panel title="Secrets à renouveler">
            {(secrets.data ?? []).length === 0 ? <Empty>Aucun secret partagé à renouveler.</Empty> : null}
            {(secrets.data ?? []).map((s) => (
              <div className="pp-line" key={s.id}>
                <div className="pp-line__main">
                  <strong>{s.title}</strong>
                </div>
                <Pill tone={s.status === 'renewed' ? 'success' : 'warning'}>
                  {s.status === 'renewed' ? 'Renouvelé' : 'À renouveler'}
                </Pill>
                <button type="button" className="tk-btn tk-btn--small" onClick={() => renew.mutate(s)}>
                  {s.status === 'renewed' ? 'Rouvrir' : 'Marquer renouvelé'}
                </button>
              </div>
            ))}
          </Panel>
          {planned ? (
            <Panel title="Clôture du départ">
              <p>
                La restitution du matériel est{' '}
                <strong>
                  {emp.equipment?.status === 'returned'
                    ? 'faite'
                    : emp.equipment?.status === 'assigned'
                      ? 'attendue'
                      : 'sans objet'}
                </strong>
                .
              </p>
              {emp.equipment?.status === 'assigned' ? (
                <label className="pp-check">
                  <input
                    type="checkbox"
                    checked={override}
                    onChange={(ev) => setOverride(ev.target.checked)}
                  />
                  Clôturer quand même (les RH débloquent)
                </label>
              ) : null}
              <div className="pp-btn-row" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="tk-btn"
                  disabled={close.isPending || !!emp.departureClosedAt}
                  onClick={() => close.mutate(undefined)}
                >
                  Clôturer le départ
                </button>
              </div>
              <ErrorLine error={close.error} />
            </Panel>
          ) : null}
        </div>
        <div>
          <Panel
            tone="danger"
            title="Départ immédiat"
            action={<Pill tone="danger">Réservé aux RH et à l’administrateur</Pill>}
          >
            <p>
              Coupe tous les accès maintenant : compte ID désactivé, sessions révoquées, boîte redirigée.
              L’action ne se défait pas depuis People.
            </p>
            <Notice>
              <strong>Ce qui sera notifié, tout de suite</strong>
              <ul>
                <li>
                  {team ? `L’équipe ${team.name} (${members.length} personnes)` : 'L’équipe de la personne'},
                  dans sa liste À faire
                </li>
                <li>Les administrateurs</li>
                <li>La direction, désignée dans les réglages</li>
              </ul>
              Journalisé : qui, quand, motif, comptes fermés.
            </Notice>
            <form onSubmit={(ev) => ev.preventDefault()}>
              <Field label="Motif, obligatoire">
                <textarea value={nowReason} onChange={(ev) => setNowReason(ev.target.value)} />
              </Field>
              <Field label="Pour confirmer, saisir le nom de la personne">
                <input
                  value={confirmation}
                  onChange={(ev) => setConfirmation(ev.target.value)}
                  placeholder={emp.name}
                  autoComplete="off"
                />
              </Field>
              <p className="pp-note">Le bouton reste inactif tant que le nom ne correspond pas.</p>
              <div className="pp-btn-row">
                <button
                  type="button"
                  className="tk-btn pp-btn-danger"
                  disabled={
                    confirmation !== emp.name || !nowReason.trim() || cut.isPending || emp.status === 'left'
                  }
                  onClick={() => cut.mutate(undefined)}
                >
                  Couper les accès maintenant
                </button>
                <Link className="tk-btn" to="/movements">
                  Annuler
                </Link>
              </div>
              <ErrorLine error={cut.error} />
              {cut.isSuccess ? (
                <Notice tone="success">
                  Accès coupés. L’équipe, les administrateurs et la direction sont prévenus.
                </Notice>
              ) : null}
            </form>
          </Panel>
        </div>
      </div>
    </HrOnly>
  );
}
