#!/usr/bin/env node
import { Command } from 'commander';
import { agentCommand } from './commands/agent.js';
import { firewallCommand, policyCommand } from './commands/firewall.js';
import { uiCommand } from './commands/ui.js';
import { serveCommand } from './commands/serve.js';

const program = new Command();

program
  .name('loop')
  .description('obsurve: Loop Engineering for intelligent observability')
  .version('0.1.0');

program
  .command('serve')
  .description('Start OTLP receiver and API server')
  .option('--otlp-port <port>', 'OTLP/HTTP receiver port (default 4318, env OBSURVE_OTLP_PORT)')
  .option('--api-port <port>', 'API server port (default 8080, env OBSURVE_API_PORT)')
  .action(serveCommand);

program
  .command('ui')
  .description('Serve the built web UI dashboard (proxies /api to `loop serve`)')
  .option('--port <port>', 'UI port (default 4173, env OBSURVE_UI_PORT)')
  .option('--api-url <url>', 'API server to proxy /api to (default http://localhost:8080, env OBSURVE_API_URL)')
  .action(uiCommand);

program
  .command('agent:analyze <trace-id>')
  .description('Analyze agent trace for loops and inefficiencies')
  .action((traceId) => agentCommand('analyze', traceId));

program
  .command('firewall:analyze')
  .description('Analyze telemetry for cardinality issues')
  .action(() => firewallCommand('analyze'));

program
  .command('firewall:policy <action> [args...]')
  .description('Manage firewall policies (list|add)')
  .action(policyCommand);

program.parse(process.argv);
