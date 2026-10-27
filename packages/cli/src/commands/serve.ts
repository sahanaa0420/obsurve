import { Storage, OTLPReceiver } from '@obsurve/core';
import express from 'express';
import cors from 'cors';

export async function serveCommand() {
  console.log('🚀 Starting obsurve OTLP receiver and API server...\n');

  const storage = new Storage();
  const receiver = new OTLPReceiver(storage, 4318);

  // Create API server on port 8080
  const apiApp = express();
  apiApp.use(cors());
  apiApp.use(express.json());

  // API endpoints
  apiApp.get('/api/snapshots', (req, res) => {
    try {
      const snapshots = storage.listSnapshots();
      res.json(snapshots);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch snapshots' });
    }
  });

  apiApp.get('/api/incidents', (req, res) => {
    try {
      const incidents = storage.listIncidents();
      res.json(incidents);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch incidents' });
    }
  });

  apiApp.get('/api/traces', (req, res) => {
    try {
      // Get all agent traces - we need to add a method to Storage
      const traces = storage.listAgentTraces();
      res.json(traces);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch traces' });
    }
  });

  apiApp.get('/api/firewall/warnings', (req, res) => {
    try {
      const warnings = storage.getCardinalityWarnings();
      res.json(warnings);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch firewall warnings' });
    }
  });

  apiApp.get('/api/firewall/metrics', (req, res) => {
    try {
      const metrics = storage.getMetricCardinality();
      res.json(metrics);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch metric cardinality' });
    }
  });

  apiApp.listen(8080, () => {
    console.log('🌐 API server listening on http://localhost:8080');
    console.log('   Snapshots: http://localhost:8080/api/snapshots');
    console.log('   Incidents: http://localhost:8080/api/incidents');
    console.log('   Traces: http://localhost:8080/api/traces');
    console.log('   Firewall: http://localhost:8080/api/firewall/*\n');
  });

  await receiver.start();

  console.log('✨ Ready to receive OpenTelemetry data');
  console.log('   Configure your application to send OTLP data to:');
  console.log('   http://localhost:4318\n');

  // Keep process alive
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down...');
    receiver.stop();
    storage.close();
    process.exit(0);
  });
}
