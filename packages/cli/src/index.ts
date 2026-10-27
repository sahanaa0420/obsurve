#!/usr/bin/env node
import { Command } from 'commander';
import { demoCommand } from './commands/demo.js';
import { diffCommand } from './commands/diff.js';
import { incidentCommand } from './commands/incident.js';
import { agentCommand } from './commands/agent.js';
import { firewallCommand } from './commands/firewall.js';
import { uiCommand } from './commands/ui.js';
import { serveCommand } from './commands/serve.js';
import { snapshotCommand, logCommand, policyCommand } from './commands/snapshot.js';

const program = new Command();

program
  .name('loop')
  .description('obsurve: Loop Engineering for intelligent observability')
  .version('0.1.0');

program
  .command('demo')
  .description('Run synthetic demo scenario')
  .action(demoCommand);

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
  .command('snapshot <action>')
  .description('Manage production snapshots (create|list)')
  .action(snapshotCommand);

program
  .command('log')
  .description('Show production timeline')
  .action(logCommand);

program
  .command('diff <snapshot-a> <snapshot-b>')
  .description('Diff two production snapshots')
  .action(diffCommand);

program
  .command('incident')
  .description('Incident analysis commands')
  .action(() => {
    program.outputHelp();
  });

program
  .command('incident:analyze <id>')
  .description('Analyze an incident')
  .action((id) => incidentCommand('analyze', id));

program
  .command('incident:match <id>')
  .description('Find similar incidents')
  .action((id) => incidentCommand('match', id));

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
