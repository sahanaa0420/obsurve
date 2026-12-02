import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router-dom';
import Overview from './pages/Overview';
import Incidents from './pages/Incidents';
import IncidentPage from './pages/Incident';
import Deploys from './pages/Deploys';
import AgentTraces from './pages/AgentTraces';
import Firewall from './pages/Firewall';

const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');

export default function App() {
  return (
    <BrowserRouter>
      <a className="skip" href="#main">Skip to content</a>
      <nav className="nav" aria-label="Main">
        <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true" />obsurve</Link>
        <ul className="nav-links">
          <li><NavLink to="/" end className={navClass}>Overview</NavLink></li>
          <li><NavLink to="/incidents" className={navClass}>Incidents</NavLink></li>
          <li><NavLink to="/deploys" className={navClass}>Deploys</NavLink></li>
        </ul>
        <ul className="nav-links secondary">
          <li><NavLink to="/agents" className={navClass}>Agent traces</NavLink></li>
          <li><NavLink to="/firewall" className={navClass}>Firewall</NavLink></li>
        </ul>
      </nav>
      <main id="main">
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/incidents" element={<Incidents />} />
          <Route path="/incidents/:id" element={<IncidentPage />} />
          <Route path="/deploys" element={<Deploys />} />
          <Route path="/agents" element={<div className="container"><AgentTraces /></div>} />
          <Route path="/firewall" element={<div className="container"><Firewall /></div>} />
          <Route path="*" element={<div className="page"><h1>Not found</h1><p className="quiet-note"><Link to="/">Back to the overview</Link></p></div>} />
        </Routes>
      </main>
    </BrowserRouter>
  );
}
