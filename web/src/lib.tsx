import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAppId } from '@tunako/contracts/apps';
import { ApiError, AppMark, useApi, useIsAdmin } from '@tunako/react';
import { type ReactNode, useMemo } from 'react';
import { Link } from 'react-router';

// ---- types: what the pages read from the API (openapi/people.yaml) ----

export interface Employee {
  id: string;
  urn: string;
  status: 'draft' | 'validated' | 'active' | 'left';
  userId?: string | null;
  accountStatus?: 'planned' | 'active' | null;
  name: string;
  photoUrl?: string | null;
  email?: string | null;
  phone?: string | null;
  jobTitle?: string;
  type?: 'employee' | 'intern' | 'contractor' | 'guest';
  teamUrn?: string | null;
  teamUrns?: string[];
  managerId?: string | null;
  siteId?: string | null;
  needsComputer?: boolean;
  sponsorId?: string | null;
  jobTemplateId?: string | null;
  contractType?: string | null;
  startDate?: string;
  probationEndDate?: string | null;
  endDate?: string | null;
  probation?: {
    status: string;
    decidedBy?: string | null;
    decidedAt?: string | null;
    comment?: string | null;
  } | null;
  contractDocument?: {
    status: string;
    fileUrn?: string | null;
    signRequestUrn?: string | null;
    signedAt?: string | null;
  };
  welcomeFolderUrn?: string | null;
  hrFolderUrn?: string | null;
  equipment?: { status: 'none' | 'assigned' | 'returned'; returnedAt?: string | null };
  departureClosedAt?: string | null;
  emergencyContact?: { name: string; phone: string; relationship?: string } | null;
  personalAddress?: string | null;
}

export interface Team {
  id: string;
  urn: string;
  name: string;
  parentId: string | null;
  leadId: string | null;
  memberCount: number;
  absenceAlertPercent: number | null;
}
export interface Site {
  id: string;
  name: string;
  country: string;
  timeZone: string;
}
export interface LeaveType {
  id: string;
  name: string;
  unit: 'day' | 'half-day';
  counting: 'mon-fri' | 'mon-sat';
  requiresProof: boolean;
  keepsBalance: boolean;
  ruleSet: 'fr' | 'generic';
  accrualRules: Array<{
    siteId: string | null;
    frequency: string;
    amount: number;
    cap?: number | null;
    carryOverMax?: number | null;
    periodStartsOn?: string;
  }>;
}
export interface Balance {
  leaveTypeId: string;
  accrued: number;
  taken: number;
  pending: number;
  balance: number;
  expiresOn: string | null;
}
export interface LeaveRequest {
  id: string;
  urn: string;
  employeeId: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  halfDayStart?: boolean;
  halfDayEnd?: boolean;
  days: number;
  status: 'pending' | 'approved' | 'refused' | 'cancelled' | 'correction_pending';
  comment?: string | null;
  decisionReason?: string | null;
  createdAt: string;
  correction?: { startDate: string; endDate: string } | null;
}
export interface Preview {
  days: number;
  balanceAfter: number | null;
  overlaps: string[];
  teamLoad: Array<{ date: string; absent: number; teamSize: number }>;
  blocking: string[];
}
export interface Step {
  app: string;
  phase: 'arrival' | 'departure';
  status: 'pending' | 'done' | 'failed' | 'not-enabled';
  reason: string | null;
  updatedAt: string | null;
}
export interface ChecklistItem {
  id: string;
  phase: 'arrival' | 'departure';
  title: string;
  assignee: string;
  dueOn: string;
  status: 'open' | 'done';
}
export interface Absences {
  items: Array<{
    employeeId: string;
    name: string;
    startDate: string;
    endDate: string;
    leaveTypeId?: string;
  }>;
  alertDays: Array<{ date: string; teamUrn: string; absent: number; teamSize: number }>;
}

// ---- API access: every query key starts with `people`, so the live stream refreshes it ----

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function usePeople() {
  const api = useApi('people');
  return useMemo(() => {
    /** JSON in, JSON out through the kit's verbs; a raw string body (the CSV import) goes through `request`. */
    async function send<T>(
      method: Method,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<T> {
      if (typeof body === 'string') {
        const res = await api.request(path, { method, headers, body });
        const text = await res.text();
        const parsed =
          text && (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text;
        if (!res.ok) throw new ApiError(res.status, parsed);
        return parsed as T;
      }
      if (method === 'GET') return api.get<T>(path);
      if (method === 'POST') return api.post<T>(path, body);
      if (method === 'PUT') return api.put<T>(path, body);
      if (method === 'PATCH') return api.patch<T>(path, body);
      return api.del<T>(path);
    }
    /** A text answer (CSV exports and templates). */
    async function text(path: string): Promise<string> {
      const res = await api.request(path);
      const out = await res.text();
      if (!res.ok) throw new ApiError(res.status, out);
      return out;
    }
    return { send, text };
  }, [api]);
}

export function useGet<T>(path: string | null, options: { enabled?: boolean } = {}) {
  const people = usePeople();
  return useQuery({
    queryKey: ['people', path],
    queryFn: () => people.send<T>('GET', path as string),
    enabled: path !== null && options.enabled !== false,
  });
}

/** A write, then every `people` query is read again. */
export function useAct<T = unknown, V = unknown>(
  method: Method,
  path: string | ((v: V) => string),
  body?: (v: V) => unknown,
) {
  const people = usePeople();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) =>
      people.send<T>(method, typeof path === 'function' ? path(v) : path, body ? body(v) : v),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['people'] }),
  });
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const b = err.body as { message?: string | string[]; blocking?: string[] } | string | undefined;
    if (typeof b === 'object' && b?.blocking) return b.blocking.map((c) => BLOCKING[c] ?? c).join(' ');
    const m = typeof b === 'string' ? b : b?.message;
    return `${Array.isArray(m) ? m.join(' ; ') : (m ?? 'Erreur')} (${err.status})`;
  }
  return err instanceof Error ? err.message : String(err);
}

export const BLOCKING: Record<string, string> = {
  'insufficient-balance': 'Solde insuffisant.',
  overlap: 'Chevauchement avec un autre congé.',
  'proof-required': 'Un justificatif est obligatoire.',
  'no-working-day': 'Aucun jour décompté sur cette période.',
};

/** What the signed-in person may do, probed once: `hr` (hr or admin), `log` (dpo or admin). */
export function useCaps() {
  const people = usePeople();
  const probe = (path: string) => ({
    queryKey: ['people', 'cap', path],
    queryFn: async () => {
      try {
        await people.send('GET', path);
        return true;
      } catch {
        return false;
      }
    },
    staleTime: 300_000,
  });
  // An admin token says it on its own claim (no request); HR and the DPO are roles only People knows.
  const admin = useIsAdmin();
  const hr = useQuery({ ...probe('/api/settings/roles'), enabled: !admin });
  const log = useQuery({ ...probe('/api/access-log?limit=1'), enabled: !admin });
  return { hr: admin || hr.data === true, log: admin || log.data === true };
}

export const useMe = () => useGet<Employee>('/api/me/employee');

// ---- formatting, in French ----

const date = (opts: Intl.DateTimeFormatOptions) => (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', ...opts }).format(
        new Date(`${iso.slice(0, 10)}T00:00:00Z`),
      )
    : '';
export const fmtDay = date({ day: 'numeric', month: 'short' });
export const fmtDayLong = date({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const fmtFull = date({ day: 'numeric', month: 'long', year: 'numeric' });
export const fmtShort = date({ weekday: 'short', day: 'numeric', month: 'short' });
export const fmtMoment = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('fr-FR', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(iso))
    : '';
export const days = (n: number) => `${String(n).replace('.', ',')} j`;
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const daysUntil = (iso: string) =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000);

export const TYPE_LABEL: Record<string, string> = {
  employee: 'Salarié',
  intern: 'Stagiaire',
  contractor: 'Prestataire',
  guest: 'Invité',
};
export const STATUS_LABEL: Record<string, string> = {
  draft: 'Brouillon',
  validated: 'Arrivée à venir',
  active: 'En poste',
  left: 'Parti',
};
export const LEAVE_STATUS: Record<string, [string, Tone]> = {
  pending: ['En attente de validation', 'warning'],
  approved: ['Approuvé', 'success'],
  refused: ['Refusé', 'danger'],
  cancelled: ['Annulé', 'neutral'],
  correction_pending: ['Correction à valider', 'warning'],
};
/** The account pill of the arrivals list: what ID reported, or the start of the record when ID says nothing. */
export function accountLabel(e: Pick<Employee, 'status' | 'accountStatus'>): string {
  if (e.status === 'draft') return 'Brouillon';
  if (e.accountStatus === 'active' || e.status === 'active') return 'Compte actif';
  return e.accountStatus === 'planned' ? 'Compte planifié' : 'Compte en attente';
}
export const APP_LABEL: Record<string, string> = {
  id: 'ID',
  mail: 'Mail',
  chat: 'Chat',
  drive: 'Drive',
  notes: 'Notes',
  tasks: 'Tasks',
  sign: 'Sign',
  docs: 'Docs',
  vault: 'Vault',
  expenses: 'Expenses',
  devices: 'Devices',
  crm: 'CRM',
};

// ---- small pieces, in the look of the mockups ----

/** An app named in a list: its mark, then its name. */
export function AppName({ app }: { app: string }) {
  return (
    <span className="pp-appname">
      {isAppId(app) ? <AppMark app={app} size={20} /> : null}
      <strong>{APP_LABEL[app] ?? app}</strong>
    </span>
  );
}

export type Tone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

export const Pill = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => (
  <span className={`pp-pill pp-pill--${tone}`}>{children}</span>
);

export function Avatar({ name, photo, size = 48 }: { name: string; photo?: string | null; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size / 2.8) };
  if (photo) return <img className="pp-avatar" style={style} src={photo} alt="" />;
  return (
    <span className="pp-avatar" style={style} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="pp-head">
      <div>
        <h1 className="pp-title">{title}</h1>
        {sub ? <p className="pp-sub">{sub}</p> : null}
      </div>
      {actions ? <div className="pp-actions">{actions}</div> : null}
    </div>
  );
}

export function Crumbs({ trail }: { trail: Array<[string, string?]> }) {
  return (
    <nav className="pp-crumbs" aria-label="Fil d'Ariane">
      {trail.map(([label, to], i) => (
        <span key={label}>
          {i > 0 ? ' / ' : ''}
          {to ? <Link to={to}>{label}</Link> : label}
        </span>
      ))}
    </nav>
  );
}

export function Panel({
  title,
  note,
  action,
  children,
  tone,
}: {
  title?: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  tone?: 'danger';
}) {
  return (
    <section className={`pp-panel${tone ? ` pp-panel--${tone}` : ''}`}>
      {title ? (
        <header className="pp-panel__head">
          <h2>{title}</h2>
          {note ? <span className="pp-note">{note}</span> : null}
          {action}
        </header>
      ) : null}
      <div className="pp-panel__body">{children}</div>
    </section>
  );
}

export function KV({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="pp-kv">
      {rows
        .filter(([k, v]) => k === 'Nom complet' || (v !== '' && v !== null && v !== undefined))
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v ?? ''}</dd>
          </div>
        ))}
    </dl>
  );
}

export const Notice = ({ children, tone = 'info' }: { children: ReactNode; tone?: Tone }) => (
  <div className={`pp-notice pp-notice--${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
    {children}
  </div>
);

export const Field = ({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child, passed in
  <label className={`pp-field${wide ? ' pp-field--wide' : ''}`}>
    <span>{label}</span>
    {children}
  </label>
);

export const Empty = ({ children }: { children: ReactNode }) => <p className="pp-empty">{children}</p>;
export const Loading = () => <p className="pp-empty">Chargement…</p>;

export function ErrorLine({ error }: { error: unknown }) {
  return error ? (
    <p className="tk-error" role="alert">
      {errorText(error)}
    </p>
  ) : null;
}

/** Names by id, for the pages that show a manager or a team. */
export function useNames() {
  const emps = useGet<Employee[]>('/api/employees?status=all');
  const fallback = useGet<Employee[]>('/api/employees');
  const list = emps.data ?? fallback.data ?? [];
  const teams = useGet<Team[]>('/api/teams').data ?? [];
  const sites = useGet<Site[]>('/api/sites').data ?? [];
  return useMemo(
    () => ({
      employees: list,
      teams,
      sites,
      person: (id?: string | null) => list.find((e) => e.id === id),
      team: (urnOrId?: string | null) => teams.find((t) => t.id === urnOrId?.split(':').pop()),
      site: (id?: string | null) => sites.find((s) => s.id === id),
    }),
    [list, teams, sites],
  );
}

export async function download(people: ReturnType<typeof usePeople>, path: string, filename: string) {
  const text = await people.text(path);
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
