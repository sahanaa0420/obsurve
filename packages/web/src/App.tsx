import { useEffect, useState } from 'react';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import Overview from './pages/Overview';
import Incidents from './pages/Incidents';
import IncidentPage from './pages/Incident';
import Deploys from './pages/Deploys';
import AgentTraces from './pages/AgentTraces';
import Firewall from './pages/Firewall';
import { Glyph, GLYPH, ThemeToggle } from './components/ui';

const QUICKSTART = 'https://github.com/sahanaa0420/obsurve/blob/main/docs/quickstart.md';
const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');

const PRIMARY = [['/', 'Overview', GLYPH.overview], ['/incidents', 'Incidents', GLYPH.incidents], ['/deploys', 'Deploys', GLYPH.deploys]];
const SECONDARY = [['/agents', 'Agent traces', GLYPH.traces], ['/firewall', 'Firewall', GLYPH.firewall]];

const NavList = ({ items }: { items: string[][] }) => (
  <ul className="nav-list">
    {items.map(([to, label, d]) => (
      <li key={to}><NavLink to={to} end={to === '/'} className={navClass}><Glyph d={d} />{label}</NavLink></li>
    ))}
  </ul>
);

/** Left rail on wide screens; below 860 px a top bar whose menu button opens the same nav as a drawer. */
function Sidebar() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <aside className="sidebar" data-open={open ? '' : undefined}>
        <div className="sidebar-top">
          <Link to="/" className="brand">
            <svg className="brand-mark" viewBox="0 0 50 50" aria-hidden="true">
              <circle className="ink" cx="24" cy="24" r="17" strokeWidth="3.5" />
              <path className="ink" d="M36.5 36.5 47 47" strokeWidth="5" />
              <path className="flat" d="M12 30h9" strokeWidth="3" />
              <path className="rise" d="M21 30V18.5h14" strokeWidth="3" />
              <circle className="rise" cx="21" cy="30" r="2.6" />
            </svg>
            obsurve
          </Link>
          <button type="button" className="icon-btn menu-btn" aria-expanded={open} aria-controls="sidebar-nav"
            aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen((o) => !o)}>
            <Glyph d={open ? GLYPH.close : GLYPH.menu} />
          </button>
        </div>
        <nav id="sidebar-nav" className="sidebar-nav" aria-label="Main">
          <NavList items={PRIMARY} />
          <NavList items={SECONDARY} />
          <div className="sidebar-foot">
            <a className="nav-link" href={QUICKSTART} target="_blank" rel="noreferrer"><Glyph d={GLYPH.help} />Connect your app</a>
            <ThemeToggle />
          </div>
        </nav>
      </aside>
      {open && <div className="scrim" aria-hidden="true" onClick={() => setOpen(false)} />}
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app">
        <Sidebar />
        <main id="main" className="main">
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/incidents" element={<Incidents />} />
            <Route path="/incidents/:id" element={<IncidentPage />} />
            <Route path="/deploys" element={<Deploys />} />
            <Route path="/agents" element={<AgentTraces />} />
            <Route path="/firewall" element={<Firewall />} />
            <Route path="*" element={<div className="page"><h1>Not found</h1><p className="quiet-note"><Link to="/">Back to the overview</Link></p></div>} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
