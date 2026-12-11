import { useApi } from '@tunako/react';
import { type ReactNode, useState } from 'react';
import { NavLink } from 'react-router';
import {
  Avatar,
  type Employee,
  Empty,
  ErrorLine,
  errorText,
  Field,
  fmtMoment,
  KV,
  type LeaveType,
  Loading,
  Notice,
  PageHead,
  Panel,
  Pill,
  type Site,
  type Team,
  useAct,
  useCaps,
  useGet,
  useNames,
  usePeople,
} from '../lib';

function AdminShell({ children }: { children: ReactNode }) {
  const caps = useCaps();
  return (
    <div className="pp-with-side">
      <aside className="pp-side" aria-label="Administration de People">
        <p className="pp-side__title">Administration de People</p>
        {caps.hr ? <NavLink to="/admin/import">Importer</NavLink> : null}
        {caps.hr ? <NavLink to="/admin/settings">Réglages</NavLink> : null}
        {caps.hr ? <NavLink to="/admin/teams">Équipes et sites</NavLink> : null}
        {caps.log ? <NavLink to="/admin/log">Journal d’accès</NavLink> : null}
      </aside>
      <div className="pp-main">{children}</div>
    </div>
  );
}

// ---- import: CSV or Entra, preview, settle, apply ----

interface Row {
  index: number;
  action: 'create' | 'update' | 'skip' | 'error';
  employeeId: string | null;
  candidates: string[];
  errors: string[];
}
interface Import {
  id: string;
  source: string;
  status: 'previewed' | 'applied';
  counts: Record<string, number>;
  rows: Row[];
  report: null | {
    created: number;
    updated: number;
    skipped: number;
    failed: Array<{ index: number; message: string }>;
    accountsPending: number;
  };
}
interface Rec {
  name: string;
  email?: string;
  sourceId?: string;
}

const ACTION: Record<Row['action'], [string, 'success' | 'info' | 'warning' | 'danger' | 'neutral']> = {
  create: ['Nouveau', 'info'],
  update: ['Mise à jour', 'success'],
  skip: ['Rien à changer', 'neutral'],
  error: ['À vérifier', 'warning'],
};

export function ImportPage() {
  const people = usePeople();
  const id = useApi('id');
  const names = useNames();
  const [imp, setImp] = useState<Import | null>(null);
  const [records, setRecords] = useState<Rec[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [paste, setPaste] = useState('');
  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const preview = (source: 'csv' | 'entra', recs: Rec[]) =>
    act(async () => {
      setRecords(recs);
      setChoices({});
      setImp(await people.send<Import>('POST', '/api/imports', { source, records: recs }));
    });
  const fromCsv = (file: File) =>
    act(async () => {
      const text = await file.text();
      const res = await people.send<Import>('POST', '/api/imports?source=csv', text, {
        'Content-Type': 'text/csv',
      });
      setRecords(
        text
          .split(/\r?\n/)
          .slice(1)
          .filter(Boolean)
          .map((l) => ({ name: l.split(/[;,]/)[0], email: l.split(/[;,]/)[1] })),
      );
      setImp(res);
    });
  const fromEntra = () =>
    act(async () => {
      const run = await id.post<{ importId: string }>('/api/entra/sync/run', { dryRun: true });
      setRecords([]);
      setImp(await people.send<Import>('GET', `/api/imports/${run.importId}`));
    });
  const fromPaste = () =>
    act(async () => {
      await preview('entra', JSON.parse(paste));
    });
  const reconcile = () =>
    act(async () => {
      const decisions = Object.entries(choices).map(([index, v]) => ({
        index: Number(index),
        employeeId: v === 'new' ? null : v,
      }));
      setImp(await people.send<Import>('POST', `/api/imports/${imp?.id}/reconcile`, { decisions }));
    });
  const apply = () =>
    act(async () => setImp(await people.send<Import>('POST', `/api/imports/${imp?.id}/apply`, {})));

  const ambiguous = (imp?.rows ?? []).filter((r) => r.candidates.length > 0);
  const open = imp?.status === 'previewed';
  const toCreate = imp?.counts.create ?? 0;
  const label = (r: Row) =>
    records[r.index]?.name ?? names.person(r.employeeId)?.name ?? `Ligne ${r.index + 1}`;

  return (
    <AdminShell>
      <PageHead
        title="Importer des personnes"
        sub="Depuis Entra ID ou un fichier CSV. Répétable sans doublon."
      />
      <Notice>
        <strong>Dans cet ordre.</strong> People est la source des comptes. L’import crée d’abord une fiche
        People pour chaque personne nouvelle, puis ID crée le compte à partir de cette fiche. Aucun compte
        n’est créé directement depuis Entra.
      </Notice>
      <div className="pp-grid pp-grid--even">
        <Panel title="Entra ID">
          <p>ID lit les comptes d’Entra et les remet à People : l’aperçu ne crée rien.</p>
          <button type="button" className="tk-btn tk-btn--primary" disabled={busy} onClick={fromEntra}>
            Lire les comptes Entra (aperçu)
          </button>
          <Field label="Ou coller une liste JSON d’ID">
            <textarea
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder='[{"sourceId":"…","name":"…","email":"…","teamNames":["…"]}]'
            />
          </Field>
          <button type="button" className="tk-btn" disabled={busy || !paste.trim()} onClick={fromPaste}>
            Aperçu de la liste
          </button>
        </Panel>
        <Panel title="Fichier CSV">
          <p>
            Un modèle de fichier est fourni. Les équipes d’une personne sont séparées par <code>|</code>.
          </p>
          <p>
            <button
              type="button"
              className="tk-btn"
              onClick={async () => {
                const t = await people.send<string>('GET', '/api/imports/csv-template');
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([t], { type: 'text/csv' }));
                a.download = 'modele-people.csv';
                a.click();
              }}
            >
              Télécharger le modèle
            </button>
          </p>
          <Field label="Choisir un fichier CSV">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void fromCsv(f);
              }}
            />
          </Field>
        </Panel>
      </div>
      <ErrorLine error={error} />
      {imp ? (
        <>
          <div className="pp-grid pp-grid--stats" style={{ marginBottom: 24 }}>
            <div className="pp-stat">
              <strong>{imp.rows.length}</strong>
              <span>comptes lus</span>
            </div>
            <div className="pp-stat">
              <strong>{imp.counts.update + imp.counts.skip}</strong>
              <span>rapprochés d’une fiche existante</span>
            </div>
            <div className="pp-stat">
              <strong>{imp.counts.create}</strong>
              <span>nouvelles fiches à créer</span>
            </div>
            <div className="pp-stat">
              <strong>{imp.counts.error}</strong>
              <span>à vérifier avant import</span>
            </div>
          </div>
          <Panel title="Comptes à traiter" note={`${imp.rows.length} lignes`}>
            <div className="pp-panel__body--flush">
              <table className="pp-table">
                <thead>
                  <tr>
                    <th>Personne</th>
                    <th>Rapprochement</th>
                    <th>Ce que fera l’import</th>
                  </tr>
                </thead>
                <tbody>
                  {imp.rows.map((r) => {
                    const [text, tone] = ACTION[r.action];
                    return (
                      <tr key={r.index}>
                        <td>
                          <strong>{label(r)}</strong>
                          <div className="pp-note">{records[r.index]?.email}</div>
                        </td>
                        <td>
                          <Pill tone={tone}>{r.candidates.length ? 'À vérifier' : text}</Pill>
                        </td>
                        <td>
                          {r.errors.length
                            ? r.errors.join(' ; ')
                            : r.action === 'create'
                              ? 'Créer la fiche, puis le compte ID'
                              : r.action === 'update'
                                ? 'Mettre la fiche à jour'
                                : 'Fiche existante, aucun changement'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
          {open && ambiguous.length ? (
            <Panel title="Deux fiches pourraient correspondre">
              <p>L’import ne devine pas : choisissez pour chaque ligne.</p>
              {ambiguous.map((r) => (
                <fieldset key={r.index} style={{ border: 0, padding: 0, marginBottom: 16 }}>
                  <legend>
                    <strong>{label(r)}</strong>
                  </legend>
                  {r.candidates.map((c) => (
                    <label className="pp-check" key={c}>
                      <input
                        type="radio"
                        name={`row-${r.index}`}
                        checked={choices[r.index] === c}
                        onChange={() => setChoices({ ...choices, [r.index]: c })}
                      />
                      Rattacher à la fiche existante {names.person(c)?.name ?? c}
                    </label>
                  ))}
                  <label className="pp-check">
                    <input
                      type="radio"
                      name={`row-${r.index}`}
                      checked={choices[r.index] === 'new'}
                      onChange={() => setChoices({ ...choices, [r.index]: 'new' })}
                    />
                    Créer une nouvelle fiche
                  </label>
                </fieldset>
              ))}
              <button
                type="button"
                className="tk-btn"
                disabled={busy || Object.keys(choices).length === 0}
                onClick={reconcile}
              >
                Appliquer mes choix
              </button>
            </Panel>
          ) : null}
          {open ? (
            <div className="pp-btn-row" style={{ marginBottom: 24 }}>
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={busy || imp.counts.create + imp.counts.update === 0}
                onClick={apply}
              >
                Importer {toCreate} fiche{toCreate > 1 ? 's' : ''} et créer leurs comptes
              </button>
            </div>
          ) : imp.report ? (
            <Notice tone={imp.report.failed.length ? 'warning' : 'success'}>
              <strong>Import terminé.</strong> {imp.report.created} créées, {imp.report.updated} mises à jour,{' '}
              {imp.report.skipped} inchangées, {imp.report.accountsPending} compte(s) ID en attente.
              {imp.report.failed.map((f) => (
                <div key={`${f.index}${f.message}`}>
                  Ligne {f.index + 1} : {f.message}
                </div>
              ))}
            </Notice>
          ) : null}
        </>
      ) : null}
      <Panel title="Règles de cet import">
        <KV
          rows={[
            ['Rapprochement', 'Par identifiant de la source, puis par adresse mail, puis par nom exact'],
            ['Compte ID', 'Créé depuis la fiche, jamais depuis Entra'],
            ['Répétable', 'Oui, sans doublon, tant que la synchro Entra tourne'],
          ]}
        />
      </Panel>
    </AdminShell>
  );
}

// ---- settings ----

const LEVELS: Record<string, string> = {
  all: 'Tous',
  manager: 'Manager et RH',
  hr: 'RH seuls',
  self: 'La personne seule',
};
const SECTION_LABEL: Record<string, string> = {
  contact: 'Identité, coordonnées pro',
  job: 'Poste, équipe, manager',
  contract: 'Contrat, période d’essai',
  emergency: 'Contact d’urgence',
  personal: 'Adresse personnelle (cloisonnée)',
};

export function AdminSettings() {
  const types = useGet<LeaveType[]>('/api/leave-types');
  const names = useNames();
  const vis = useGet<Record<string, string>>('/api/settings/visibility');
  const roles = useGet<{ hr: string[]; dpo: string[]; director: string[] }>('/api/settings/roles');
  const addDefaults = useAct<unknown, string>('POST', '/api/leave-types/defaults', (ruleSet) => ({
    ruleSet,
  }));
  const saveVis = useAct('PUT', '/api/settings/visibility', (v: Record<string, string>) => v);
  const saveRoles = useAct(
    'PUT',
    '/api/settings/roles',
    (v: { hr: string[]; dpo: string[]; director: string[] }) => v,
  );
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [roleDraft, setRoleDraft] = useState<{ hr: string[]; dpo: string[]; director: string[] } | null>(
    null,
  );
  const [site, setSite] = useState('');
  const [year, setYear] = useState(new Date().getFullYear());
  const siteId = site || names.sites[0]?.id;
  const holidays = useGet<Array<{ id: string; date: string; name: string; source: string }>>(
    siteId ? `/api/holidays?siteId=${siteId}&year=${year}` : null,
  );
  const importFr = useAct('POST', '/api/holidays/import', () => ({ siteId, year, country: 'FR' }));
  const del = useAct<unknown, string>('DELETE', (i) => `/api/holidays/${i}`);
  const [newDay, setNewDay] = useState({ date: '', name: '' });
  const addDay = useAct('POST', '/api/holidays', () => ({ siteId, ...newDay }));
  const [newType, setNewType] = useState({
    name: '',
    unit: 'day',
    counting: 'mon-fri',
    frequency: 'yearly',
    amount: '0',
    cap: '',
    carry: '',
  });
  const addType = useAct('POST', '/api/leave-types', () => ({
    name: newType.name,
    unit: newType.unit,
    counting: newType.counting,
    keepsBalance: newType.frequency !== 'none',
    accrualRules:
      newType.frequency === 'none'
        ? []
        : [
            {
              siteId: null,
              frequency: newType.frequency,
              amount: Number(newType.amount),
              cap: newType.cap ? Number(newType.cap) : null,
              carryOverMax: newType.carry ? Number(newType.carry) : null,
              periodStartsOn: '01-01',
            },
          ],
  }));
  const levels = draft ?? vis.data;
  const rl = roleDraft ?? roles.data;
  const accounts = names.employees.filter((e: Employee) => e.userId);
  const toggle = (role: 'hr' | 'dpo' | 'director', uid: string) => {
    if (!rl) return;
    const list = rl[role].includes(uid) ? rl[role].filter((x) => x !== uid) : [...rl[role], uid];
    setRoleDraft({ ...rl, [role]: list });
  };
  const roleLabel = { hr: 'RH', dpo: 'DPO', director: 'Dirigeant (reçoit les départs immédiats)' } as const;

  return (
    <AdminShell>
      <PageHead title="Réglages de People" sub="Congés, rôles, visibilité et rétention" />
      <Panel
        title="Types de congés"
        action={
          <span className="pp-btn-row">
            <button type="button" className="tk-btn" onClick={() => addDefaults.mutate('fr')}>
              Ajouter les règles France
            </button>
            <button type="button" className="tk-btn" onClick={() => addDefaults.mutate('generic')}>
              Ajouter les règles génériques
            </button>
          </span>
        }
      >
        <div className="pp-panel__body--flush">
          {types.isPending ? <Loading /> : null}
          <table className="pp-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Unité</th>
                <th>Décompte</th>
                <th>Justificatif</th>
                <th>Solde</th>
                <th>Règle</th>
              </tr>
            </thead>
            <tbody>
              {(types.data ?? []).map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{t.unit === 'day' ? 'Jour' : 'Jour ou demi-journée'}</td>
                  <td>{t.counting === 'mon-sat' ? 'Jours ouvrables' : 'Jours ouvrés'}</td>
                  <td>{t.requiresProof ? 'Oui, visible des RH seuls' : 'Non'}</td>
                  <td>{t.keepsBalance ? 'Oui' : 'Non'}</td>
                  <td>
                    <Pill tone={t.ruleSet === 'fr' ? 'info' : 'neutral'}>
                      {t.ruleSet === 'fr' ? 'France' : 'Générique'}
                    </Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorLine error={addDefaults.error} />
      </Panel>
      <Panel title="Ajouter un type de congé">
        <form
          className="pp-form"
          onSubmit={(e) => {
            e.preventDefault();
            addType.mutate(undefined);
          }}
        >
          <Field label="Nom">
            <input
              required
              value={newType.name}
              onChange={(e) => setNewType({ ...newType, name: e.target.value })}
            />
          </Field>
          <Field label="Unité">
            <select value={newType.unit} onChange={(e) => setNewType({ ...newType, unit: e.target.value })}>
              <option value="day">Jour</option>
              <option value="half-day">Jour ou demi-journée</option>
            </select>
          </Field>
          <Field label="Décompte">
            <select
              value={newType.counting}
              onChange={(e) => setNewType({ ...newType, counting: e.target.value })}
            >
              <option value="mon-fri">Jours ouvrés (lundi au vendredi)</option>
              <option value="mon-sat">Jours ouvrables (lundi au samedi)</option>
            </select>
          </Field>
          <Field label="Acquisition">
            <select
              value={newType.frequency}
              onChange={(e) => setNewType({ ...newType, frequency: e.target.value })}
            >
              <option value="yearly">Annuelle</option>
              <option value="monthly">Mensuelle</option>
              <option value="none">Sans solde</option>
            </select>
          </Field>
          <Field label="Jours acquis par période">
            <input
              type="number"
              min="0"
              step="0.5"
              value={newType.amount}
              onChange={(e) => setNewType({ ...newType, amount: e.target.value })}
            />
          </Field>
          <Field label="Plafond">
            <input
              type="number"
              min="0"
              value={newType.cap}
              onChange={(e) => setNewType({ ...newType, cap: e.target.value })}
            />
          </Field>
          <Field label="Report maximum">
            <input
              type="number"
              min="0"
              value={newType.carry}
              onChange={(e) => setNewType({ ...newType, carry: e.target.value })}
            />
          </Field>
          <div className="pp-btn-row">
            <button type="submit" className="tk-btn">
              Ajouter
            </button>
          </div>
          <ErrorLine error={addType.error} />
        </form>
      </Panel>
      <div className="pp-grid pp-grid--even">
        <Panel title="Jours fériés par site">
          <div className="pp-btn-row" style={{ marginBottom: 12 }}>
            <select
              aria-label="Site"
              className="pp-input"
              style={{ width: 'auto' }}
              value={siteId ?? ''}
              onChange={(e) => setSite(e.target.value)}
            >
              {names.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <input
              aria-label="Année"
              type="number"
              className="pp-input"
              style={{ width: 100 }}
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
            />
            <button
              type="button"
              className="tk-btn"
              disabled={!siteId}
              onClick={() => importFr.mutate(undefined)}
            >
              Importer la France
            </button>
          </div>
          {(holidays.data ?? []).map((h) => (
            <div className="pp-line" key={h.id}>
              <div className="pp-line__main">
                <strong>{h.name}</strong>
                <span>{h.date}</span>
              </div>
              <Pill>{h.source === 'import' ? 'Calculé' : 'Manuel'}</Pill>
              <button type="button" className="tk-btn tk-btn--small" onClick={() => del.mutate(h.id)}>
                Retirer
              </button>
            </div>
          ))}
          {names.sites.length === 0 ? <Empty>Créez d’abord un site (Équipes et sites).</Empty> : null}
          <form
            className="pp-btn-row"
            style={{ marginTop: 12 }}
            onSubmit={(e) => {
              e.preventDefault();
              addDay.mutate(undefined);
            }}
          >
            <input
              aria-label="Date"
              type="date"
              required
              className="pp-input"
              style={{ width: 'auto' }}
              value={newDay.date}
              onChange={(e) => setNewDay({ ...newDay, date: e.target.value })}
            />
            <input
              aria-label="Nom du jour"
              required
              className="pp-input"
              style={{ width: 'auto' }}
              placeholder="Nom"
              value={newDay.name}
              onChange={(e) => setNewDay({ ...newDay, name: e.target.value })}
            />
            <button type="submit" className="tk-btn" disabled={!siteId}>
              Ajouter un jour
            </button>
          </form>
          <ErrorLine error={importFr.error ?? addDay.error} />
        </Panel>
        <Panel title="Visibilité par section">
          {levels ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveVis.mutate(levels);
              }}
            >
              <table className="pp-table">
                <thead>
                  <tr>
                    <th>Section de la fiche</th>
                    <th>Qui la voit</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.keys(SECTION_LABEL).map((s) => (
                    <tr key={s}>
                      <td>
                        <label htmlFor={`vis-${s}`}>{SECTION_LABEL[s]}</label>
                      </td>
                      <td>
                        <select
                          id={`vis-${s}`}
                          className="pp-input"
                          value={levels[s]}
                          onChange={(e) => setDraft({ ...levels, [s]: e.target.value })}
                        >
                          {Object.entries(LEVELS)
                            .filter(([k]) => (s === 'personal' ? k === 'hr' || k === 'self' : true))
                            .map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="pp-btn-row" style={{ marginTop: 12 }}>
                <button type="submit" className="tk-btn tk-btn--primary">
                  Enregistrer la visibilité
                </button>
                {saveVis.isSuccess ? <Pill tone="success">Enregistré</Pill> : null}
              </div>
              <ErrorLine error={saveVis.error} />
            </form>
          ) : (
            <Loading />
          )}
        </Panel>
      </div>
      <Panel title="Rôles et notifications" note="Réservé à l’administrateur">
        {rl ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveRoles.mutate(rl);
            }}
          >
            {(['hr', 'dpo', 'director'] as const).map((role) => (
              <fieldset key={role} style={{ border: 0, padding: 0, margin: '0 0 16px' }}>
                <legend>
                  <strong>{roleLabel[role]}</strong>
                </legend>
                <div className="pp-tags">
                  {accounts.map((a) => (
                    <label key={a.id} className="pp-check">
                      <input
                        type="checkbox"
                        checked={rl[role].includes(a.userId as string)}
                        onChange={() => toggle(role, a.userId as string)}
                      />
                      {a.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <p className="pp-note">
              Un départ immédiat est notifié à l’équipe de la personne, à l’administrateur et au dirigeant.
              Une fois un dirigeant désigné, la liste ne peut plus être vidée.
            </p>
            <button type="submit" className="tk-btn">
              Enregistrer les rôles
            </button>
            <ErrorLine error={saveRoles.error} />
          </form>
        ) : roles.error ? (
          <Empty>{errorText(roles.error)}</Empty>
        ) : (
          <Loading />
        )}
      </Panel>
      <Notice>
        <strong>Licence.</strong> Gratuit en auto-hébergement : aucune limite par fiche ni par salarié. Seuls
        ces réglages bornent l’usage.
      </Notice>
    </AdminShell>
  );
}

// ---- teams, sites, job templates ----

export function AdminTeams() {
  const names = useNames();
  const [team, setTeam] = useState({ name: '', parentId: '', leadId: '', absenceAlertPercent: '' });
  const [site, setSite] = useState({ name: '', country: 'FR', timeZone: 'Europe/Paris' });
  const [tpl, setTpl] = useState({ name: '', computerProfile: '', software: '', tasks: '' });
  const templates = useGet<Array<{ id: string; name: string; tasks: unknown[] }>>('/api/job-templates');
  const addTeam = useAct('POST', '/api/teams', () => ({
    name: team.name,
    parentId: team.parentId || null,
    leadId: team.leadId || null,
    absenceAlertPercent: team.absenceAlertPercent ? Number(team.absenceAlertPercent) : null,
  }));
  const delTeam = useAct<unknown, string>('DELETE', (id) => `/api/teams/${id}`);
  const addSite = useAct('POST', '/api/sites', () => site);
  const delSite = useAct<unknown, string>('DELETE', (id) => `/api/sites/${id}`);
  // One task per line: "title | manager|it|hr|employee | days from the start date".
  const tasks = tpl.tasks
    .split('\n')
    .map((l) => l.split('|').map((x) => x.trim()))
    .filter((p) => p[0])
    .map((p) => ({ title: p[0], assignee: p[1] || 'manager', dueOffsetDays: Number(p[2] ?? 0) || 0 }));
  const addTpl = useAct('POST', '/api/job-templates', () => ({
    name: tpl.name,
    computerProfile: tpl.computerProfile || null,
    software: tpl.software
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    tasks,
  }));
  const delTpl = useAct<unknown, string>('DELETE', (id) => `/api/job-templates/${id}`);
  const nameOf = (t: Team) => names.teams.find((p) => p.id === t.parentId)?.name;

  return (
    <AdminShell>
      <PageHead title="Équipes et sites" sub="L’arbre des équipes devient les groupes d’ID" />
      <div className="pp-grid pp-grid--even">
        <Panel title="Équipes">
          {names.teams.map((t) => (
            <div className="pp-line" key={t.id}>
              <div className="pp-line__main">
                <strong>{t.name}</strong>
                <span>
                  {[
                    nameOf(t) ? `sous ${nameOf(t)}` : 'au sommet',
                    `${t.memberCount} personnes`,
                    names.person(t.leadId) ? `responsable ${names.person(t.leadId)?.name}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <button type="button" className="tk-btn tk-btn--small" onClick={() => delTeam.mutate(t.id)}>
                Supprimer
              </button>
            </div>
          ))}
          <ErrorLine error={delTeam.error} />
          <form
            className="pp-form"
            style={{ marginTop: 16 }}
            onSubmit={(e) => {
              e.preventDefault();
              addTeam.mutate(undefined, {
                onSuccess: () => setTeam({ name: '', parentId: '', leadId: '', absenceAlertPercent: '' }),
              });
            }}
          >
            <Field label="Nouvelle équipe">
              <input
                required
                value={team.name}
                onChange={(e) => setTeam({ ...team, name: e.target.value })}
              />
            </Field>
            <Field label="Équipe parente">
              <select value={team.parentId} onChange={(e) => setTeam({ ...team, parentId: e.target.value })}>
                <option value="">Aucune</option>
                {names.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Responsable">
              <select value={team.leadId} onChange={(e) => setTeam({ ...team, leadId: e.target.value })}>
                <option value="">Aucun</option>
                {names.employees.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Seuil d’alerte d’absences (%)">
              <input
                type="number"
                min="1"
                max="100"
                value={team.absenceAlertPercent}
                onChange={(e) => setTeam({ ...team, absenceAlertPercent: e.target.value })}
              />
            </Field>
            <div className="pp-btn-row">
              <button type="submit" className="tk-btn tk-btn--primary">
                Créer l’équipe
              </button>
            </div>
            <ErrorLine error={addTeam.error} />
          </form>
        </Panel>
        <Panel title="Sites">
          {names.sites.map((s: Site) => (
            <div className="pp-line" key={s.id}>
              <div className="pp-line__main">
                <strong>{s.name}</strong>
                <span>
                  {s.country} · {s.timeZone}
                </span>
              </div>
              <button type="button" className="tk-btn tk-btn--small" onClick={() => delSite.mutate(s.id)}>
                Supprimer
              </button>
            </div>
          ))}
          <ErrorLine error={delSite.error} />
          <form
            className="pp-form"
            style={{ marginTop: 16 }}
            onSubmit={(e) => {
              e.preventDefault();
              addSite.mutate(undefined);
            }}
          >
            <Field label="Nouveau site">
              <input
                required
                value={site.name}
                onChange={(e) => setSite({ ...site, name: e.target.value })}
              />
            </Field>
            <Field label="Pays (ISO)">
              <input
                required
                maxLength={2}
                value={site.country}
                onChange={(e) => setSite({ ...site, country: e.target.value })}
              />
            </Field>
            <Field label="Fuseau horaire">
              <input
                required
                value={site.timeZone}
                onChange={(e) => setSite({ ...site, timeZone: e.target.value })}
              />
            </Field>
            <div className="pp-btn-row">
              <button type="submit" className="tk-btn tk-btn--primary">
                Créer le site
              </button>
            </div>
            <ErrorLine error={addSite.error} />
          </form>
        </Panel>
      </div>
      <Panel title="Modèles de poste" note="Ce que reçoit une nouvelle personne à ce poste">
        {(templates.data ?? []).map((t) => (
          <div className="pp-line" key={t.id}>
            <div className="pp-line__main">
              <strong>{t.name}</strong>
              <span>{t.tasks.length} tâches</span>
            </div>
            <button type="button" className="tk-btn tk-btn--small" onClick={() => delTpl.mutate(t.id)}>
              Supprimer
            </button>
          </div>
        ))}
        <form
          className="pp-form"
          style={{ marginTop: 16 }}
          onSubmit={(e) => {
            e.preventDefault();
            addTpl.mutate(undefined, {
              onSuccess: () => setTpl({ name: '', computerProfile: '', software: '', tasks: '' }),
            });
          }}
        >
          <Field label="Nom du modèle">
            <input required value={tpl.name} onChange={(e) => setTpl({ ...tpl, name: e.target.value })} />
          </Field>
          <Field label="Profil d’ordinateur">
            <select
              value={tpl.computerProfile}
              onChange={(e) => setTpl({ ...tpl, computerProfile: e.target.value })}
            >
              <option value="">Aucun</option>
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
              <option value="linux">Linux</option>
            </select>
          </Field>
          <Field label="Logiciels (séparés par des virgules)">
            <input value={tpl.software} onChange={(e) => setTpl({ ...tpl, software: e.target.value })} />
          </Field>
          <Field label="Tâches : titre | manager, it, hr ou employee | jours depuis l’arrivée" wide>
            <textarea
              value={tpl.tasks}
              onChange={(e) => setTpl({ ...tpl, tasks: e.target.value })}
              placeholder="Préparer le poste | it | -2"
            />
          </Field>
          <div className="pp-btn-row">
            <button type="submit" className="tk-btn tk-btn--primary">
              Créer le modèle
            </button>
          </div>
          <ErrorLine error={addTpl.error} />
        </form>
      </Panel>
    </AdminShell>
  );
}

// ---- the access log ----

export function AdminLog() {
  const [actor, setActor] = useState('');
  const log = useGet<{
    items: Array<{ at: string; actorId: string; employeeId: string | null; section: string; action: string }>;
  }>(`/api/access-log?limit=100${actor ? `&actorId=${encodeURIComponent(actor)}` : ''}`);
  const names = useNames();
  return (
    <AdminShell>
      <PageHead title="Journal d’accès" sub="Qui a ouvert ou modifié quelle fiche et quelle section" />
      <div className="pp-filters" style={{ gridTemplateColumns: '1fr' }}>
        <Field label="Identifiant de la personne qui a consulté">
          <input
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            placeholder="Filtrer par identifiant"
          />
        </Field>
      </div>
      {log.error ? <Notice tone="warning">{errorText(log.error)}</Notice> : null}
      <Panel>
        <div className="pp-panel__body--flush">
          <table className="pp-table">
            <thead>
              <tr>
                <th>Quand</th>
                <th>Qui</th>
                <th>Fiche</th>
                <th>Section</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {(log.data?.items ?? []).map((i) => (
                <tr key={`${i.at}${i.actorId}${i.section}${i.action}${i.employeeId}`}>
                  <td>{fmtMoment(i.at)}</td>
                  <td>{i.actorId}</td>
                  <td>
                    {i.employeeId ? (
                      <span className="pp-btn-row">
                        <Avatar name={names.person(i.employeeId)?.name ?? '?'} size={24} />
                        {names.person(i.employeeId)?.name ?? i.employeeId}
                      </span>
                    ) : (
                      'Liste'
                    )}
                  </td>
                  <td>{i.section}</td>
                  <td>
                    {i.action === 'view' ? 'Consultation' : i.action === 'edit' ? 'Modification' : 'Export'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {log.data?.items.length === 0 ? <Empty>Aucune entrée.</Empty> : null}
      </Panel>
    </AdminShell>
  );
}
