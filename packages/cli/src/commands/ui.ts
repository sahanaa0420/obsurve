import { Command } from 'commander';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import express, { Request, Response } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export async function uiCommand() {
  console.log('🚀 Starting obsurve UI dashboard...\n');

  // Resolve web package directory relative to this file
  // This file is at packages/cli/dist/commands/ui.js
  // We want packages/web/dist
  const webDistDir = resolve(__dirname, '../../../web/dist');

  const app = express();

  // Proxy API requests to backend
  const apiProxy = createProxyMiddleware({
    target: 'http://localhost:8080',
    changeOrigin: true,
  });
  app.use('/api', apiProxy as any);

  // Serve static files
  app.use(express.static(webDistDir));

  // SPA fallback - handle all unmatched routes
  app.use((req: Request, res: Response) => {
    res.sendFile(resolve(webDistDir, 'index.html'));
  });

  const PORT = 4173;
  app.listen(PORT, () => {
    console.log(`✨ UI dashboard running at http://localhost:${PORT}`);
    console.log(`   Make sure the API server is running at http://localhost:8080`);
    console.log(`   Start it with: loop serve\n`);
  });

  // Keep process alive
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down...');
    process.exit(0);
  });
}
