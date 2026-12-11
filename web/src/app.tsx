import { TunakoBar } from '@tunako/react';
import { useEffect, useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { useCaps, usePeople } from './lib';
import { AdminLog, AdminSettings, AdminTeams, ImportPage } from './pages/admin';
import { Directory, EmployeePage, OrgChart } from './pages/directory';
import { Approvals, Calendar, MyLeave } from './pages/leave';
import { ArrivalTracking, DeparturePage, Movements, NewArrival } from './pages/movements';

const TABS = [
  { to: '/', label: 'Annuaire', match: (p: string) => p === '/' || p.startsWith('/people') },
  { to: '/orgchart', label: 'Organigramme', match: (p: string) => p.startsWith('/orgchart') },
  { to: '/movements', label: 'Arrivées et départs', match: (p: string) => p.startsWith('/movements') },
  { to: '/leave', label: 'Congés', match: (p: string) => p.startsWith('/leave') },
  { to: '/admin/import', label: 'Administration', match: (p: string) => p.startsWith('/admin'), hr: true },
];

function Header() {
  const { pathname } = useLocation();
  const caps = useCaps();
  return (
    <div className="pp-appbar">
      <Link to="/" className="pp-appbar__name">
        People
      </Link>
      <nav aria-label="People">
        {TABS.filter((t) => !t.hr || caps.hr || caps.log).map((t) => (
          <Link key={t.to} to={t.to} aria-current={t.match(pathname) ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** `/r/<urn>` is where the cards of this app point: forward to the page of the object. */
function Reference() {
  const { '*': rest } = useParams();
  const urn = rest ?? '';
  const id = urn.split(':').pop() ?? '';
  const type = urn.split(':')[4];
  const people = usePeople();
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    if (type === 'employee') setTarget(`/people/${id}`);
    else if (type === 'team') setTarget(`/?team=${encodeURIComponent(urn)}`);
    else if (type === 'leave') {
      people.send<{ employeeId: string }>('GET', `/api/leave-requests/${id}`).then(
        (r) => setTarget(`/leave/approvals?request=${id}&employee=${r.employeeId}`),
        () => setTarget('/leave'),
      );
    } else setTarget('/');
  }, [type, id, urn, people]);
  return target ? <Navigate to={target} replace /> : <p className="pp-empty">Ouverture…</p>;
}

export function App() {
  return (
    <BrowserRouter>
      <div className="tk-page pp-shell">
        <TunakoBar />
        <Header />
        <main className="pp-main" id="main">
          <Routes>
            <Route path="/" element={<Directory />} />
            <Route path="/people/:id" element={<EmployeePage />} />
            <Route path="/orgchart" element={<OrgChart />} />
            <Route path="/movements" element={<Movements />} />
            <Route path="/movements/new" element={<NewArrival />} />
            <Route path="/movements/:id/arrival" element={<ArrivalTracking />} />
            <Route path="/movements/:id/departure" element={<DeparturePage />} />
            <Route path="/leave" element={<MyLeave />} />
            <Route path="/leave/approvals" element={<Approvals />} />
            <Route path="/leave/calendar" element={<Calendar />} />
            <Route path="/admin/import" element={<ImportPage />} />
            <Route path="/admin/settings" element={<AdminSettings />} />
            <Route path="/admin/teams" element={<AdminTeams />} />
            <Route path="/admin/log" element={<AdminLog />} />
            <Route path="/r/*" element={<Reference />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
