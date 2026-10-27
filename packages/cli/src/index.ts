#!/usr/bin/env node
import { Command } from 'commander';
import { demoCommand } from './commands/demo';
import { diffCommand } from './commands/diff';
import { incidentCommand } from './commands/incident';
import { agentCommand } from './commands/agent';
import { firewallCommand } from './commands/firewall';
import { uiCommand } from './commands/ui';
import { serveCommand } from './commands/serve';
import { snapshotCommand, logCommand, policyCommand } from './commands/snapshot';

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
  .description('Start OTLP receiver server')
  .action(serveCommand);

program
  .command('ui')
  .description('Start web UI dashboard')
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
