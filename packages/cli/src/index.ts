#!/usr/bin/env node
import { Command } from 'commander';
import { agentCommand } from './commands/agent.js';
import { firewallCommand, policyCommand } from './commands/firewall.js';
import { statusCommand } from './commands/status.js';
import { whyCommand } from './commands/why.js';
import { incidentsCommand, incidentNoteCommand } from './commands/incidents.js';
import { deploysCommand } from './commands/deploys.js';
import { setClientOptions } from './client.js';
import chalk from 'chalk';
import { serveCommand } from './commands/serve.js';
import { demoCommand } from './commands/demo.js';

const program = new Command();

program
  .name('loop')
  .description('obsurve: Loop Engineering for intelligent observability')
  .version('0.1.0')
  .option('--server <url>', 'obsurve server for status/why/incidents/deploys (env OBSURVE_URL, default http://localhost:8080)')
  .option('--token <token>', 'API token; prefer env OBSURVE_TOKEN (a flag shows up in ps and shell history)')
  .hook('preAction', (cmd) => setClientOptions({ server: cmd.opts().server, token: cmd.opts().token }));

program
  .command('serve')
  .description('Run everything: OTLP receiver, API, web UI and regression watcher')
  .option('--otlp-port <port>', 'OTLP/HTTP receiver port (default 4318, env OBSURVE_OTLP_PORT)')
  .option('--api-port <port>', 'API server port (default 8080, env OBSURVE_API_PORT)')
  .option('--host <host>', 'bind address (default 127.0.0.1, env OBSURVE_HOST)')
  .option('--db <path>', 'database file (default ~/.obsurve/data.db, env OBSURVE_DB_PATH)')
  .action(serveCommand);

program
  .command('demo')
  .description('Replay synthetic traffic through the real pipeline, then serve the UI on it')
  .option('--no-serve', 'print the story and exit')
  .option('--api-port <port>', 'API/UI port (default 8080)')
  .option('--db <path>', 'demo database (default ~/.obsurve/demo.db; recreated each run)')
  .action(demoCommand);

program
  .command('status')
  .description('Services, deploy verdicts and recent incidents')
  .action(statusCommand);

program
  .command('why <target>')
  .description('Explain an incident (INC-id) or compare versions of a service')
  .option('--endpoint <endpoint>', 'endpoint, e.g. "POST /checkout"')
  .option('--env <environment>', 'environment')
  .option('--baseline <version>', 'baseline version')
  .option('--candidate <version>', 'candidate version')
  .option('--since <when>', 'only requests since 30m, 2h, 1d or a date')
  .action(whyCommand);

program.command('incidents').description('List incidents').action(incidentsCommand);

program
  .command('incident:note <id> <text...>')
  .description('Add a note to an incident')
  .action(incidentNoteCommand);

program.command('deploys [service]').description('List deploys and their verdicts').action(deploysCommand);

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

program.parseAsync(process.argv).catch((error: Error) => {
  console.error(chalk.red(`Error: ${error.message}`));
  process.exit(1);
});
