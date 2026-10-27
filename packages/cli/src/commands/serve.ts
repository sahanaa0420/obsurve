import { Storage, OTLPReceiver } from '@obsurve/core';
import express from 'express';

export async function serveCommand() {
  console.log('🚀 Starting obsurve OTLP receiver and API server...\n');

  const storage = new Storage();
  const receiver = new OTLPReceiver(storage, 4318);

  await receiver.start();

  // Start REST API server
  const apiApp = express();
  apiApp.use(express.json());
  
  // GET /api/snapshots - List all snapshots
  apiApp.get('/api/snapshots', (req, res) => {
    try {
      const limit = parseInt(req.query.limit as string) || 100;
      const snapshots = storage.listSnapshots(limit);
      res.json({ snapshots });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch snapshots' });
    }
  });
  
  // GET /api/snapshots/:id - Get specific snapshot
  apiApp.get('/api/snapshots/:id', (req, res) => {
    try {
      const snapshot = storage.getSnapshot(req.params.id);
      if (!snapshot) {
        return res.status(404).json({ error: 'Snapshot not found' });
      }
      res.json(snapshot);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch snapshot' });
    }
  });
  
  // GET /api/incidents - List all incidents
  apiApp.get('/api/incidents', (req, res) => {
    try {
      const limit = parseInt(req.query.limit as string) || 100;
      const incidents = storage.listIncidents(limit);
      res.json({ incidents });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch incidents' });
    }
  });
  
  // GET /api/incidents/:id - Get specific incident
  apiApp.get('/api/incidents/:id', (req, res) => {
    try {
      const incident = storage.getIncident(req.params.id);
      if (!incident) {
        return res.status(404).json({ error: 'Incident not found' });
      }
      res.json(incident);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch incident' });
    }
  });
  
  // GET /api/traces - List all agent traces
  apiApp.get('/api/traces', (req, res) => {
    try {
      const signals = storage.getSignals('trace', 100);
      res.json({ traces: signals });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch traces' });
    }
  });
  
  // GET /api/traces/:id - Get specific agent trace
  apiApp.get('/api/traces/:id', (req, res) => {
    try {
      const trace = storage.getAgentTrace(req.params.id);
      if (!trace) {
        return res.status(404).json({ error: 'Trace not found' });
      }
      res.json(trace);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch trace' });
    }
  });
  
  // GET /api/firewall/reports - List cardinality reports
  apiApp.get('/api/firewall/reports', (req, res) => {
    try {
      const signals = storage.getSignals('metric', 1000);
      res.json({ reports: signals });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch firewall reports' });
    }
  });
  
  // GET /api/firewall/policies - List firewall policies
  apiApp.get('/api/firewall/policies', (req, res) => {
    try {
      const policies = storage.listPolicies();
      res.json({ policies });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch policies' });
    }
  });
  
  const apiServer = apiApp.listen(8080, () => {
    console.log('🌐 REST API server listening on port 8080');
    console.log('   API endpoints:');
    console.log('   - GET  http://localhost:8080/api/snapshots');
    console.log('   - GET  http://localhost:8080/api/incidents');
    console.log('   - GET  http://localhost:8080/api/traces');
    console.log('   - GET  http://localhost:8080/api/firewall/reports');
    console.log('   - GET  http://localhost:8080/api/firewall/policies\n');
  });

  console.log('✨ Ready to receive OpenTelemetry data');
  console.log('   Configure your application to send OTLP data to:');
  console.log('   http://localhost:4318\n');

  // Keep process alive
  process.on('SIGINT', async () => {
    console.log('\n👋 Shutting down...');
    await receiver.stop();
    apiServer.close();
    storage.close();
    process.exit(0);
  });
}
