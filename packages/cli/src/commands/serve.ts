import type { Server } from 'http';
import { Storage, OTLPReceiver, createApiApp } from '@obsurve/core';

export interface ServeOptions {
  otlpPort?: string;
  apiPort?: string;
}

function parsePort(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Error: invalid ${label} port "${value}"`);
    process.exit(2);
  }
  return port;
}

export async function serveCommand(options: ServeOptions = {}) {
  const otlpPort = parsePort(options.otlpPort ?? process.env.OBSURVE_OTLP_PORT, 4318, 'OTLP');
  const apiPort = parsePort(options.apiPort ?? process.env.OBSURVE_API_PORT, 8080, 'API');

  console.log('🚀 Starting obsurve OTLP receiver and API server...\n');

  const storage = new Storage();
  const receiver = new OTLPReceiver(storage, otlpPort);
  let apiServer: Server | undefined;

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`\n👋 Received ${signal}, shutting down...`);
    try {
      await Promise.all([
        receiver.stop(),
        new Promise<void>((resolve) => {
          if (!apiServer) return resolve();
          apiServer.close(() => resolve());
          apiServer.closeAllConnections();
        }),
      ]);
      storage.close();
      process.exit(0);
    } catch (error) {
      console.error('Error during shutdown:', error);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    apiServer = await new Promise<Server>((resolve, reject) => {
      const server = createApiApp(storage).listen(apiPort);
      server.once('listening', () => resolve(server));
      server.once('error', reject);
    });
    await receiver.start();
  } catch (error: any) {
    console.error(`Error: failed to start servers: ${error.message}`);
    apiServer?.close();
    storage.close();
    process.exit(1);
  }

  const apiAddress = apiServer.address();
  const boundApiPort = apiAddress && typeof apiAddress === 'object' ? apiAddress.port : apiPort;
  console.log(`🌐 API server listening on http://localhost:${boundApiPort}`);
  console.log(`   Snapshots: http://localhost:${boundApiPort}/api/snapshots`);
  console.log(`   Incidents: http://localhost:${boundApiPort}/api/incidents`);
  console.log(`   Traces: http://localhost:${boundApiPort}/api/traces`);
  console.log(`   Firewall: http://localhost:${boundApiPort}/api/firewall/{warnings,metrics}\n`);
  console.log('✨ Ready to receive OpenTelemetry data (OTLP/HTTP, JSON or protobuf)');
  console.log('   Configure your application to send OTLP data to:');
  console.log(`   http://localhost:${receiver.getPort()}\n`);
}
