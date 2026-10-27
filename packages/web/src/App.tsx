import { useState } from 'react';
import Timeline from './pages/Timeline';
import Incidents from './pages/Incidents';
import AgentTraces from './pages/AgentTraces';
import Firewall from './pages/Firewall';

type Tab = 'timeline' | 'incidents' | 'agents' | 'firewall';

function App() {
  const [activeTab, setActiveTab] = useState<Tab>('timeline');

  return (
    <div>
      <nav className="nav">
        <div className="nav-logo">obsurve</div>
        <ul className="nav-links">
          <li>
            <a
              href="#"
              className={`nav-link ${activeTab === 'timeline' ? 'active' : ''}`}
              onClick={(e) => {
                e.preventDefault();
                setActiveTab('timeline');
              }}
            >
              Timeline
            </a>
          </li>
          <li>
            <a
              href="#"
              className={`nav-link ${activeTab === 'incidents' ? 'active' : ''}`}
              onClick={(e) => {
                e.preventDefault();
                setActiveTab('incidents');
              }}
            >
              Incidents
            </a>
          </li>
          <li>
            <a
              href="#"
              className={`nav-link ${activeTab === 'agents' ? 'active' : ''}`}
              onClick={(e) => {
                e.preventDefault();
                setActiveTab('agents');
              }}
            >
              Agent Traces
            </a>
          </li>
          <li>
            <a
              href="#"
              className={`nav-link ${activeTab === 'firewall' ? 'active' : ''}`}
              onClick={(e) => {
                e.preventDefault();
                setActiveTab('firewall');
              }}
            >
              Firewall
            </a>
          </li>
        </ul>
      </nav>

      <div className="container">
        {activeTab === 'timeline' && <Timeline />}
        {activeTab === 'incidents' && <Incidents />}
        {activeTab === 'agents' && <AgentTraces />}
        {activeTab === 'firewall' && <Firewall />}
      </div>
    </div>
  );
}

export default App;
