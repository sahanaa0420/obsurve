import { existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import type { Server } from 'http';
import express, { Request, Response } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface UiOptions {
  port?: string;
  apiUrl?: string;
}

export async function uiCommand(options: UiOptions = {}) {
  const port = Number(options.port ?? process.env.OBSURVE_UI_PORT ?? 4173);
  const apiUrl = options.apiUrl ?? process.env.OBSURVE_API_URL ?? 'http://localhost:8080';
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Error: invalid UI port "${options.port}"`);
    process.exit(2);
  }

  // This file is packages/cli/dist/commands/ui.js; the built UI is packages/web/dist.
  // Resolved from the file location, so it works from any working directory.
  const webDistDir = resolve(__dirname, '../../../web/dist');
  if (!existsSync(resolve(webDistDir, 'index.html'))) {
    console.error(`Error: web UI is not built (missing ${webDistDir}/index.html). Run \`npm run build\` first.`);
    process.exit(1);
  }

  console.log('🚀 Starting obsurve UI dashboard...\n');

  const app = express();

  // The UI calls same-origin /api/*; forward it to the API started by `loop serve`.
  // Context filter (not app.use('/api', ...)) so the /api prefix is preserved when proxying.
  app.use(createProxyMiddleware('/api', { target: apiUrl, changeOrigin: true }) as any);

  app.use(express.static(webDistDir));

  // SPA fallback
  app.use((_req: Request, res: Response) => {
    res.sendFile(resolve(webDistDir, 'index.html'));
  });

  const server = await new Promise<Server>((resolveListen, reject) => {
    const s = app.listen(port);
    s.once('listening', () => resolveListen(s));
    s.once('error', reject);
  }).catch((error: any) => {
    console.error(`Error: failed to start UI server: ${error.message}`);
    process.exit(1);
  });

  const address = server.address();
  const boundPort = address && typeof address === 'object' ? address.port : port;
  console.log(`✨ UI dashboard running at http://localhost:${boundPort}`);
  console.log(`   /api requests are proxied to ${apiUrl}`);
  console.log('   Start the API with: loop serve\n');

  const shutdown = (signal: string) => {
    console.log(`\n👋 Received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
