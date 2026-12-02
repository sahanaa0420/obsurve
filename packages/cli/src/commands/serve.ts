import { existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import type { Server } from 'http';
import chalk from 'chalk';
import { Storage, OTLPReceiver, Watcher, watcherOptionsFromEnv, createApiApp } from '@obsurve/core';

export interface ServeOptions {
  db?: string;
  otlpPort?: string;
  apiPort?: string;
  host?: string;
  /** false: never send webhooks (the demo serves fake data). */
  webhooks?: false;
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

// This file is packages/cli/dist/commands/serve.js; the built UI is packages/web/dist (resolved from here, not the cwd).
const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../web/dist');

/** The single always-on process: OTLP receiver + API + web UI + watcher. */
export async function serveCommand(options: ServeOptions = {}) {
  const otlpPort = parsePort(options.otlpPort ?? process.env.OBSURVE_OTLP_PORT, 4318, 'OTLP');
  const apiPort = parsePort(options.apiPort ?? process.env.OBSURVE_API_PORT, 8080, 'API');
  const host = options.host ?? (process.env.OBSURVE_HOST || '127.0.0.1');
  const token = process.env.OBSURVE_TOKEN || undefined;

  console.log('Starting obsurve...\n');

  const storage = new Storage(options.db || undefined);
  const receiver = new OTLPReceiver(storage, otlpPort, { token, host });
  const watcherOpts = { ...watcherOptionsFromEnv(), ...(options.webhooks === false ? { webhookUrl: undefined } : {}) };
  const watcher = new Watcher(storage, watcherOpts);
  let apiServer: Server | undefined;

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`\nReceived ${signal}, shutting down...`);
    try {
      await watcher.stop(); // waits for an in-flight tick; must precede storage.close()
      await Promise.all([
        receiver.stop(),
        new Promise<void>((done) => {
          if (!apiServer) return done();
          apiServer.close(() => done());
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
    apiServer = await new Promise<Server>((resolveServer, reject) => {
      const server = createApiApp(storage, { token, webDir, minRequests: watcherOpts.minRequests }).listen(apiPort, host);
      server.once('listening', () => resolveServer(server));
      server.once('error', reject);
    });
    await receiver.start();
  } catch (error: any) {
    console.error(`Error: failed to start servers: ${error.message}`);
    apiServer?.close();
    storage.close();
    process.exit(1);
  }
  watcher.start(watcherOpts.intervalMs ?? 30_000);

  const addr = apiServer.address();
  const boundApiPort = addr && typeof addr === 'object' ? addr.port : apiPort;
  const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host.includes(':') ? `[${host}]` : host;
  console.log(`OTLP endpoint: http://${shown}:${receiver.getPort()}`);
  console.log(`UI:            http://${shown}:${boundApiPort}\n`);
  console.log('Configure your app with:');
  console.log(`  OTEL_EXPORTER_OTLP_ENDPOINT=http://${shown}:${receiver.getPort()}`);
  console.log('  OTEL_RESOURCE_ATTRIBUTES=service.version=<your version>\n');
  if (!token && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    console.warn(chalk.yellow(`Warning: listening on ${host} with no OBSURVE_TOKEN set; anyone who can reach this host can read and write telemetry. Set OBSURVE_TOKEN.`));
  }
  if (!existsSync(resolve(webDir, 'index.html'))) {
    console.warn(chalk.yellow(`Warning: web UI is not built (missing ${webDir}/index.html); run \`npm run build\`. The API and CLI still work.`));
  }
}
