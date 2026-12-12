import { RefCard, useApps } from '@tunako/react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  Avatar,
  type Balance,
  Crumbs,
  days,
  daysUntil,
  download,
  type Employee,
  Empty,
  ErrorLine,
  Field,
  fmtDay,
  fmtFull,
  fmtMoment,
  KV,
  type LeaveType,
  Loading,
  Notice,
  PageHead,
  Panel,
  Pill,
  STATUS_LABEL,
  type Team,
  TYPE_LABEL,
  useAct,
  useCaps,
  useGet,
  useMe,
  useNames,
  usePeople,
} from '../lib';

const PAGE = 12;
const Icon = ({ d }: { d: string }) => (
  <svg
    aria-hidden="true"
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={d} />
  </svg>
);
const PHONE =
  'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z';
const MAIL = 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm18 2-10 7L2 6';
const CHAT = 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z';

/** The tags under a name: a coming arrival, a planned departure. */
function MovementTags({ e }: { e: Employee }) {
  return (
    <>
      {e.status === 'validated' && e.startDate && daysUntil(e.startDate) > 0 ? (
        <Pill tone="info">Arrive le {fmtDay(e.startDate)}</Pill>
      ) : null}
      {e.status !== 'left' && e.endDate ? <Pill tone="warning">Départ le {fmtDay(e.endDate)}</Pill> : null}
      {e.status === 'draft' ? <Pill>Brouillon</Pill> : null}
    </>
  );
}

function PersonCard({ e, names }: { e: Employee; names: ReturnType<typeof useNames> }) {
  const { isEnabled, apps } = useApps();
  const team = names.team(e.teamUrn);
  const site = names.site(e.siteId);
  const boss = names.person(e.managerId);
  const chat = apps.find((a) => a.id === 'chat');
  return (
    <article className="pp-person">
      <div className="pp-person__top">
        <Avatar name={e.name} photo={e.photoUrl} />
        <div>
          <h3>
            <Link to={`/people/${e.id}`}>{e.name}</Link>
          </h3>
          <div>{e.jobTitle}</div>
          <div className="pp-person__tags">
            {team ? <Pill>{team.name}</Pill> : null}
            <MovementTags e={e} />
          </div>
        </div>
      </div>
      <div className="pp-person__meta">
        {[site?.name, boss ? `Manager : ${boss.name}` : null].filter(Boolean).join(' · ')}
        <br />
        {e.email}
      </div>
      <div className="pp-person__act">
        {e.phone ? (
          <a className="pp-icon-btn" href={`tel:${e.phone}`} aria-label={`Appeler ${e.name}`}>
            <Icon d={PHONE} />
          </a>
        ) : null}
        {e.email ? (
          <a className="pp-icon-btn" href={`mailto:${e.email}`} aria-label={`Écrire un mail à ${e.name}`}>
            <Icon d={MAIL} />
          </a>
        ) : null}
        {isEnabled('chat') && chat ? (
          <a className="pp-icon-btn" href={chat.url} aria-label={`Écrire à ${e.name} sur Chat`}>
            <Icon d={CHAT} />
          </a>
        ) : null}
      </div>
    </article>
  );
}

export function Directory() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [teamUrn, setTeam] = useState(params.get('team') ?? '');
  const [siteId, setSite] = useState('');
  const [managerId, setManager] = useState('');
  const [type, setType] = useState('');
  const [view, setView] = useState<'cards' | 'list'>('cards');
  const [page, setPage] = useState(0);
  const deferred = useDeferredValue(q);
  const caps = useCaps();
  const people = usePeople();
  const names = useNames();

  const query = new URLSearchParams();
  if (deferred) query.set('q', deferred);
  if (teamUrn) query.set('teamUrn', teamUrn);
  if (siteId) query.set('siteId', siteId);
  if (managerId) query.set('managerId', managerId);
  if (type) query.set('type', type);
  const list = useGet<Employee[]>(`/api/employees?${query}`);
  const all = list.data ?? [];
  const shown = all.slice(page * PAGE, (page + 1) * PAGE);
  const pages = Math.max(1, Math.ceil(all.length / PAGE));
  const managers = useMemo(
    () => names.employees.filter((e) => names.employees.some((o) => o.managerId === e.id)),
    [names.employees],
  );
  const reset =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPage(0);
      if (params.has('team')) setParams({});
    };

  return (
    <>
      <PageHead
        title="Annuaire"
        sub={`${names.sites.map((s) => s.name).join(', ') || 'Toute l’entreprise'}`}
        actions={
          <>
            <button
              type="button"
              className="tk-btn"
              onClick={() => download(people, `/api/employees/export?${query}`, 'annuaire.csv')}
            >
              Exporter en CSV
            </button>
            {caps.hr ? (
              <Link className="tk-btn tk-btn--primary" to="/movements/new">
                Nouvelle arrivée
              </Link>
            ) : null}
          </>
        }
      />
      {/* biome-ignore lint/a11y/useSemanticElements: <search> is not in React's typings */}
      <div className="pp-filters" role="search">
        <Field label="Rechercher une personne">
          <input
            type="search"
            value={q}
            onChange={(e) => reset(setQ)(e.target.value)}
            placeholder="Nom, poste, équipe, lieu"
          />
        </Field>
        <Field label="Équipe">
          <select value={teamUrn} onChange={(e) => reset(setTeam)(e.target.value)}>
            <option value="">Toutes les équipes</option>
            {names.teams.map((t) => (
              <option key={t.id} value={t.urn}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Site">
          <select value={siteId} onChange={(e) => reset(setSite)(e.target.value)}>
            <option value="">Tous les sites</option>
            {names.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Manager">
          <select value={managerId} onChange={(e) => reset(setManager)(e.target.value)}>
            <option value="">Tous les managers</option>
            {managers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Type">
          <select value={type} onChange={(e) => reset(setType)(e.target.value)}>
            <option value="">Tous les types</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="pp-toolbar">
        <span aria-live="polite">
          {all.length} personnes · {shown.length} affichées. Tri par nom.
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: a button group, not a form fieldset */}
        <div className="pp-seg pp-hide-mobile" role="group" aria-label="Affichage">
          <button type="button" aria-pressed={view === 'cards'} onClick={() => setView('cards')}>
            Cartes
          </button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>
            Liste
          </button>
          <button type="button" onClick={() => window.location.assign('/orgchart')}>
            Organigramme
          </button>
        </div>
      </div>
      {list.isPending ? <Loading /> : null}
      <ErrorLine error={list.error} />
      {view === 'cards' ? (
        <div className="pp-cards">
          {shown.map((e) => (
            <PersonCard key={e.id} e={e} names={names} />
          ))}
        </div>
      ) : (
        <Panel>
          <table className="pp-table">
            <thead>
              <tr>
                <th>Nom</th>
                <th>Poste</th>
                <th>Équipe</th>
                <th>Site</th>
                <th>Mail</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link to={`/people/${e.id}`}>{e.name}</Link> <MovementTags e={e} />
                  </td>
                  <td>{e.jobTitle}</td>
                  <td>{names.team(e.teamUrn)?.name}</td>
                  <td>{names.site(e.siteId)?.name}</td>
                  <td>{e.email}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
      {!list.isPending && all.length === 0 ? <Empty>Personne ne correspond à ces filtres.</Empty> : null}
      <div className="pp-pager">
        <button type="button" className="tk-btn" disabled={page === 0} onClick={() => setPage(page - 1)}>
          Précédent
        </button>
        <span>
          Page {page + 1} sur {pages}
        </span>
        <button
          type="button"
          className="tk-btn"
          disabled={page + 1 >= pages}
          onClick={() => setPage(page + 1)}
        >
          Suivant
        </button>
      </div>
    </>
  );
}

// ---- the record ----

const LEVEL_TEXT: Record<string, string> = {
  all: 'tous',
  manager: 'le manager et les RH',
  hr: 'les RH',
  self: 'la personne seule',
};

const TABS = ['Infos', 'Congés', 'Documents', 'Matériel', 'Accès'] as const;

export function EmployeePage() {
  const { id = '' } = useParams();
  const e = useGet<Employee>(`/api/employees/${id}`);
  const me = useMe();
  const caps = useCaps();
  const names = useNames();
  const { isEnabled, apps } = useApps();
  const [tab, setTab] = useState<(typeof TABS)[number]>('Infos');
  const [editing, setEditing] = useState(false);
  if (e.isPending) return <Loading />;
  if (e.error || !e.data)
    return <Notice tone="danger">Cette fiche n'existe pas ou vous ne pouvez pas la voir.</Notice>;
  const emp = e.data;
  const own = me.data?.id === emp.id;
  const team = names.team(emp.teamUrn);
  const site = names.site(emp.siteId);
  const chat = apps.find((a) => a.id === 'chat');
  const tone = emp.status === 'left' ? 'neutral' : emp.status === 'draft' ? 'warning' : 'success';

  return (
    <>
      <Crumbs trail={[['Annuaire', '/'], [emp.name]]} />
      <header className="pp-hero">
        <Avatar name={emp.name} photo={emp.photoUrl} size={72} />
        <div className="pp-hero__main">
          <h1>{emp.name}</h1>
          <p>{[emp.jobTitle, team?.name, site?.name].filter(Boolean).join(' · ')}</p>
          <div className="pp-tags">
            <Pill tone={tone}>{STATUS_LABEL[emp.status]}</Pill>
            {emp.contractType ? <Pill>{emp.contractType}</Pill> : null}
            {emp.type && emp.type !== 'employee' ? <Pill tone="info">{TYPE_LABEL[emp.type]}</Pill> : null}
            {emp.userId ? (
              <Pill tone="info">Compte ID actif</Pill>
            ) : (
              <Pill tone="warning">Pas encore de compte</Pill>
            )}
            {emp.probation?.status === 'confirmed' ? <Pill>Période d'essai validée</Pill> : null}
          </div>
        </div>
        <div className="pp-actions">
          {isEnabled('chat') && chat ? (
            <a className="tk-btn" href={chat.url}>
              Écrire sur Chat
            </a>
          ) : null}
          {caps.hr || own ? (
            <button
              type="button"
              className="tk-btn"
              onClick={() => setEditing(!editing)}
              aria-expanded={editing}
            >
              {caps.hr ? 'Modifier la fiche' : 'Modifier mes coordonnées'}
            </button>
          ) : null}
          {caps.hr && emp.status !== 'left' && emp.status !== 'draft' ? (
            <Link className="tk-btn" to={`/movements/${emp.id}/departure`}>
              Enregistrer un départ
            </Link>
          ) : null}
        </div>
      </header>
      {editing ? <EditForm emp={emp} hr={caps.hr} onDone={() => setEditing(false)} /> : null}
      <div className="pp-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'Infos' ? <InfoTab emp={emp} /> : null}
      {tab === 'Congés' ? <LeaveTab emp={emp} own={own} /> : null}
      {tab === 'Documents' ? <DocumentsTab emp={emp} hr={caps.hr} /> : null}
      {tab === 'Matériel' ? <EquipmentTab emp={emp} hr={caps.hr} /> : null}
      {tab === 'Accès' ? <AccessTab emp={emp} canLog={caps.log} /> : null}
      <div className="pp-detail">
        <InfoTab emp={emp} />
      </div>
    </>
  );
}

function Hidden({ what }: { what: string }) {
  return <Empty>{what} : section masquée selon vos droits.</Empty>;
}

function InfoTab({ emp }: { emp: Employee }) {
  const names = useNames();
  const levels = useGet<Record<string, string>>('/api/settings/visibility').data;
  const note = (s: string) => (levels ? `Visible par ${LEVEL_TEXT[levels[s]] ?? ''}` : undefined);
  const boss = names.person(emp.managerId);
  const teams = (emp.teamUrns ?? []).map((u) => names.team(u)?.name).filter(Boolean);
  const hasContact = 'email' in emp;
  const hasJob = 'jobTitle' in emp;
  const hasContract = 'startDate' in emp;
  const hasEmergency = 'emergencyContact' in emp;
  const hasPersonal = 'personalAddress' in emp;
  return (
    <div className="pp-grid pp-grid--2">
      <div>
        <Panel title="Identité et coordonnées" note={note('contact')}>
          {hasContact || hasEmergency || hasPersonal ? (
            <KV
              rows={[
                ['Nom complet', emp.name],
                ...(hasContact
                  ? ([
                      ['Adresse mail', emp.email],
                      ['Téléphone professionnel', emp.phone],
                    ] as Array<[string, string | null | undefined]>)
                  : []),
                ['Lieu de travail', names.site(emp.siteId)?.name],
                ...(hasEmergency
                  ? ([
                      [
                        'Contact d’urgence',
                        emp.emergencyContact
                          ? `${emp.emergencyContact.name} · ${emp.emergencyContact.phone}`
                          : '',
                      ],
                    ] as Array<[string, string]>)
                  : []),
                ...(hasPersonal
                  ? ([['Adresse personnelle', emp.personalAddress]] as Array<
                      [string, string | null | undefined]
                    >)
                  : []),
              ]}
            />
          ) : (
            <Hidden what="Coordonnées" />
          )}
        </Panel>
        <Panel title="Poste et rattachement" note={note('job')}>
          {hasJob ? (
            <KV
              rows={[
                ['Poste', emp.jobTitle],
                ['Équipe', teams.length ? teams.join(', ') : ''],
                [
                  'Manager',
                  boss ? (
                    <Link key="m" to={`/people/${boss.id}`}>
                      {boss.name}
                    </Link>
                  ) : (
                    ''
                  ),
                ],
                ['Type de personne', emp.type ? TYPE_LABEL[emp.type] : ''],
                ...(emp.sponsorId
                  ? ([['Responsable de l’invité', names.person(emp.sponsorId)?.name]] as Array<
                      [string, string | undefined]
                    >)
                  : []),
                ...(hasContract
                  ? ([
                      ['Date d’arrivée', fmtFull(emp.startDate)],
                      ['Contrat', emp.contractType ?? ''],
                      [
                        'Fin de période d’essai',
                        emp.probationEndDate
                          ? `${fmtFull(emp.probationEndDate)}${emp.probation?.status === 'confirmed' ? ' · confirmée' : ''}`
                          : '',
                      ],
                      ['Date de sortie', emp.endDate ? fmtFull(emp.endDate) : ''],
                    ] as Array<[string, string]>)
                  : []),
              ]}
            />
          ) : (
            <Hidden what="Poste" />
          )}
        </Panel>
      </div>
      <div>
        <Panel title="Compte ID">
          <KV
            rows={[
              [
                'Statut',
                emp.userId ? (
                  <Pill key="s" tone="success">
                    Actif
                  </Pill>
                ) : (
                  <Pill key="s" tone="warning">
                    En attente
                  </Pill>
                ),
              ],
              ['Créé depuis', 'Cette fiche'],
            ]}
          />
          <p className="pp-note">
            Le compte suit la fiche : changement d’équipe, suspension et départ se font ici, pas dans ID.
          </p>
        </Panel>
        <Panel title="Liens">
          <ul className="pp-list-reset">
            {emp.hrFolderUrn ? (
              <li>
                <RefCard urn={emp.hrFolderUrn} />
              </li>
            ) : null}
            {emp.welcomeFolderUrn ? (
              <li>
                <RefCard urn={emp.welcomeFolderUrn} />
              </li>
            ) : null}
            {emp.contractDocument?.fileUrn ? (
              <li>
                <RefCard urn={emp.contractDocument.fileUrn} />
              </li>
            ) : null}
          </ul>
          {!emp.hrFolderUrn && !emp.welcomeFolderUrn && !emp.contractDocument?.fileUrn ? (
            <Empty>Aucun lien pour l’instant.</Empty>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}

function LeaveTab({ emp, own }: { emp: Employee; own: boolean }) {
  const balances = useGet<Balance[]>(`/api/employees/${emp.id}/balances`);
  const types = useGet<LeaveType[]>('/api/leave-types').data ?? [];
  if (balances.error)
    return <Empty>Les soldes de congés sont visibles de la personne, de son manager et des RH.</Empty>;
  return (
    <Panel
      title="Soldes de congés"
      action={
        own ? (
          <Link className="tk-btn tk-btn--primary" to="/leave">
            Poser un congé
          </Link>
        ) : undefined
      }
    >
      {balances.isPending ? <Loading /> : null}
      <table className="pp-table">
        <thead>
          <tr>
            <th>Type</th>
            <th>Acquis</th>
            <th>Pris</th>
            <th>En attente</th>
            <th>Disponible</th>
          </tr>
        </thead>
        <tbody>
          {(balances.data ?? []).map((b) => (
            <tr key={b.leaveTypeId}>
              <td>{types.find((t) => t.id === b.leaveTypeId)?.name}</td>
              <td>{days(b.accrued)}</td>
              <td>{days(b.taken)}</td>
              <td>{days(b.pending)}</td>
              <td>
                <strong>{days(b.balance)}</strong>
                {b.expiresOn ? <div className="pp-note">Report perdu le {fmtDay(b.expiresOn)}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

const CONTRACT_LABEL: Record<string, [string, 'neutral' | 'info' | 'success' | 'danger']> = {
  none: ['Pas de contrat à signer', 'neutral'],
  sent: ['Envoyé en signature', 'info'],
  signed: ['Signé', 'success'],
  refused: ['Refusé', 'danger'],
};

function DocumentsTab({ emp, hr }: { emp: Employee; hr: boolean }) {
  const doc = emp.contractDocument ?? { status: 'none' };
  const [fileUrn, setFileUrn] = useState(doc.fileUrn ?? '');
  const [status, setStatus] = useState(doc.status);
  const save = useAct('PUT', `/api/employees/${emp.id}/contract-document`, () => ({
    status,
    fileUrn: fileUrn || null,
  }));
  const [label, tone] = CONTRACT_LABEL[doc.status] ?? CONTRACT_LABEL.none;
  return (
    <Panel title="Documents RH" note="Les pièces restent dans Drive : People n’en garde aucune copie.">
      <KV
        rows={[
          [
            'Contrat à signer',
            <Pill key="c" tone={tone}>
              {label}
            </Pill>,
          ],
          ['Signé le', doc.signedAt ? fmtMoment(doc.signedAt) : ''],
        ]}
      />
      <ul className="pp-list-reset">
        {doc.fileUrn ? (
          <li>
            <RefCard urn={doc.fileUrn} />
          </li>
        ) : null}
        {doc.signRequestUrn ? (
          <li>
            <RefCard urn={doc.signRequestUrn} />
          </li>
        ) : null}
        {emp.hrFolderUrn ? (
          <li>
            <RefCard urn={emp.hrFolderUrn} />
          </li>
        ) : null}
        {emp.welcomeFolderUrn ? (
          <li>
            <RefCard urn={emp.welcomeFolderUrn} />
          </li>
        ) : null}
      </ul>
      {hr ? (
        <form
          className="pp-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate(undefined);
          }}
        >
          <Field label="Contrat dans Drive (URN)">
            <input
              value={fileUrn}
              onChange={(e) => setFileUrn(e.target.value)}
              placeholder="urn:tunako:…:drive:file:…"
            />
          </Field>
          <Field label="Statut">
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {Object.entries(CONTRACT_LABEL).map(([k, [l]]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <div className="pp-btn-row">
            <button type="submit" className="tk-btn" disabled={save.isPending}>
              Enregistrer
            </button>
          </div>
          <ErrorLine error={save.error} />
        </form>
      ) : null}
    </Panel>
  );
}

function EquipmentTab({ emp, hr }: { emp: Employee; hr: boolean }) {
  const set = useAct<unknown, string>('PUT', `/api/employees/${emp.id}/equipment`, (status) => ({ status }));
  const st = emp.equipment?.status ?? 'none';
  return (
    <Panel title="Matériel attribué">
      <KV
        rows={[
          ['Ordinateur demandé', emp.needsComputer ? 'Oui' : 'Non'],
          [
            'État',
            st === 'assigned' ? (
              <Pill key="e" tone="warning">
                Attribué
              </Pill>
            ) : st === 'returned' ? (
              <Pill key="e" tone="success">
                Restitué le {fmtDay(emp.equipment?.returnedAt)}
              </Pill>
            ) : (
              <Pill key="e">Aucun</Pill>
            ),
          ],
        ]}
      />
      {hr ? (
        <div className="pp-btn-row">
          {st !== 'returned' ? (
            <button type="button" className="tk-btn" onClick={() => set.mutate('returned')}>
              Marquer comme restitué
            </button>
          ) : null}
          {st === 'none' ? (
            <button type="button" className="tk-btn" onClick={() => set.mutate('assigned')}>
              Marquer comme attribué
            </button>
          ) : null}
        </div>
      ) : null}
      <ErrorLine error={set.error} />
    </Panel>
  );
}

function AccessTab({ emp, canLog }: { emp: Employee; canLog: boolean }) {
  const log = useGet<{ items: Array<{ at: string; actorId: string; section: string; action: string }> }>(
    canLog ? `/api/access-log?employeeId=${emp.id}&limit=50` : null,
  );
  if (!canLog)
    return (
      <Panel title="Journal d’accès">
        <Empty>Le journal des consultations de cette fiche est réservé au DPO et à l’administrateur.</Empty>
      </Panel>
    );
  return (
    <Panel title="Qui a ouvert ou modifié cette fiche">
      <table className="pp-table">
        <thead>
          <tr>
            <th>Quand</th>
            <th>Qui</th>
            <th>Section</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {(log.data?.items ?? []).map((i) => (
            <tr key={`${i.at}${i.section}${i.actorId}${i.action}`}>
              <td>{fmtMoment(i.at)}</td>
              <td>{i.actorId}</td>
              <td>{i.section}</td>
              <td>
                {i.action === 'view' ? 'Consultation' : i.action === 'edit' ? 'Modification' : 'Export'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {log.data?.items.length === 0 ? <Empty>Aucune consultation par un tiers.</Empty> : null}
    </Panel>
  );
}

/** HR edits the whole record; a person only their own contact details. */
function EditForm({ emp, hr, onDone }: { emp: Employee; hr: boolean; onDone: () => void }) {
  const names = useNames();
  const [f, setF] = useState({
    name: emp.name,
    email: emp.email ?? '',
    phone: emp.phone ?? '',
    jobTitle: emp.jobTitle ?? '',
    contractType: emp.contractType ?? '',
    startDate: emp.startDate ?? '',
    probationEndDate: emp.probationEndDate ?? '',
    endDate: emp.endDate ?? '',
    managerId: emp.managerId ?? '',
    siteId: emp.siteId ?? '',
    teamUrns: emp.teamUrns ?? [],
    personalAddress: emp.personalAddress ?? '',
    ecName: emp.emergencyContact?.name ?? '',
    ecPhone: emp.emergencyContact?.phone ?? '',
  });
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF({ ...f, [k]: v });
  const nul = (v: string) => (v === '' ? null : v);
  const emergency = f.ecName && f.ecPhone ? { name: f.ecName, phone: f.ecPhone } : null;
  const mine = { phone: nul(f.phone), personalAddress: nul(f.personalAddress), emergencyContact: emergency };
  const all = {
    ...mine,
    name: f.name,
    email: nul(f.email),
    jobTitle: f.jobTitle,
    contractType: nul(f.contractType),
    startDate: f.startDate,
    probationEndDate: nul(f.probationEndDate),
    endDate: nul(f.endDate),
    managerId: nul(f.managerId),
    siteId: nul(f.siteId),
    teamUrns: f.teamUrns,
  };
  const save = useAct('PATCH', hr ? `/api/employees/${emp.id}` : '/api/me/employee', () => (hr ? all : mine));
  const text = (label: string, k: keyof typeof f, type = 'text') => (
    <Field label={label}>
      <input type={type} value={f[k] as string} onChange={(e) => set(k)(e.target.value as never)} />
    </Field>
  );
  return (
    <Panel title={hr ? 'Modifier la fiche' : 'Modifier mes coordonnées'}>
      <form
        className="pp-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          save.mutate(undefined, { onSuccess: onDone });
        }}
      >
        {hr ? text('Nom complet', 'name') : null}
        {hr ? text('Adresse mail', 'email', 'email') : null}
        {text('Téléphone', 'phone', 'tel')}
        {hr ? text('Poste', 'jobTitle') : null}
        {hr ? text('Contrat', 'contractType') : null}
        {hr ? text('Date d’arrivée', 'startDate', 'date') : null}
        {hr ? text('Fin de période d’essai', 'probationEndDate', 'date') : null}
        {hr ? text('Date de sortie', 'endDate', 'date') : null}
        {hr ? (
          <>
            <Field label="Manager">
              <select value={f.managerId} onChange={(e) => set('managerId')(e.target.value)}>
                <option value="">Aucun</option>
                {names.employees
                  .filter((x) => x.id !== emp.id)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Site">
              <select value={f.siteId} onChange={(e) => set('siteId')(e.target.value)}>
                <option value="">Aucun</option>
                {names.sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <TeamPicker teams={names.teams} value={f.teamUrns} onChange={set('teamUrns')} />
          </>
        ) : null}
        {text('Adresse personnelle', 'personalAddress')}
        {text('Contact d’urgence : nom', 'ecName')}
        {text('Contact d’urgence : téléphone', 'ecPhone', 'tel')}
        <div className="pp-btn-row pp-field--wide">
          <button type="submit" className="tk-btn tk-btn--primary" disabled={save.isPending}>
            Enregistrer
          </button>
          <button type="button" className="tk-btn" onClick={onDone}>
            Annuler
          </button>
        </div>
        <ErrorLine error={save.error} />
      </form>
    </Panel>
  );
}

/** Several teams, the first one ticked is the primary. */
export function TeamPicker({
  teams,
  value,
  onChange,
}: {
  teams: Team[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <fieldset className="pp-field pp-field--wide" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
        Équipes (la première cochée est l’équipe principale)
      </legend>
      <div className="pp-tags">
        {teams.map((t) => (
          <label key={t.id} className="pp-check">
            <input
              type="checkbox"
              checked={value.includes(t.urn)}
              onChange={(e) =>
                onChange(e.target.checked ? [...value, t.urn] : value.filter((u) => u !== t.urn))
              }
            />
            {t.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ---- the org chart ----

interface OrgNode {
  employee: Employee;
  reports: OrgNode[];
}

function Branch({ nodes, names }: { nodes: OrgNode[]; names: ReturnType<typeof useNames> }) {
  return (
    <ul className={nodes.every((n) => n.reports.length === 0) && nodes.length > 1 ? 'pp-stack' : undefined}>
      {nodes.map((n) => (
        <li key={n.employee.id}>
          <Link to={`/people/${n.employee.id}`} className="pp-node">
            <Avatar name={n.employee.name} photo={n.employee.photoUrl} size={32} />
            <span>
              <strong>{n.employee.name}</strong>
              <small>
                {[n.employee.jobTitle, names.team(n.employee.teamUrn)?.name].filter(Boolean).join(' · ')}
              </small>
              <div className="pp-person__tags">
                {n.employee.status === 'validated' &&
                n.employee.startDate &&
                daysUntil(n.employee.startDate) > 0 ? (
                  <Pill tone="info">Arrive le {fmtDay(n.employee.startDate)}</Pill>
                ) : null}
                {n.employee.endDate && n.employee.status !== 'left' ? (
                  <Pill tone="warning">Départ le {fmtDay(n.employee.endDate)}</Pill>
                ) : null}
              </div>
            </span>
          </Link>
          {n.reports.length ? <Branch nodes={n.reports} names={names} /> : null}
        </li>
      ))}
    </ul>
  );
}

export function OrgChart() {
  const chart = useGet<OrgNode[]>('/api/orgchart');
  const names = useNames();
  const [team, setTeam] = useState('');
  const [site, setSite] = useState('');
  const [zoom, setZoom] = useState(1);
  const keep = (n: OrgNode): OrgNode | null => {
    const reports = n.reports.map(keep).filter((x): x is OrgNode => x !== null);
    const ok = (!team || n.employee.teamUrns?.includes(team)) && (!site || n.employee.siteId === site);
    return ok || reports.length ? { ...n, reports } : null;
  };
  const roots = (chart.data ?? []).map(keep).filter((x): x is OrgNode => x !== null);
  return (
    <>
      <PageHead
        title="Organigramme"
        sub={`Par manager, de la direction aux équipes · ${names.employees.length} personnes`}
        actions={
          <button type="button" className="tk-btn" onClick={() => window.print()}>
            Exporter en PDF
          </button>
        }
      />
      <div className="pp-filters" style={{ gridTemplateColumns: '1fr 1fr auto auto' }}>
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
        <button
          type="button"
          className="tk-btn pp-hide-mobile"
          aria-label="Réduire"
          onClick={() => setZoom(Math.max(0.4, zoom - 0.1))}
        >
          −
        </button>
        <button
          type="button"
          className="tk-btn pp-hide-mobile"
          aria-label="Agrandir"
          onClick={() => setZoom(Math.min(1.6, zoom + 0.1))}
        >
          +
        </button>
      </div>
      {chart.isPending ? <Loading /> : null}
      <div className="pp-chart">
        <div className="pp-tree" style={{ transform: `scale(${zoom})` }}>
          <Branch nodes={roots} names={names} />
        </div>
      </div>
      <p className="pp-note">
        Sur mobile, l’organigramme devient une liste hiérarchique. Le dessin est réservé au bureau.
      </p>
    </>
  );
}
