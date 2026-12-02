import chalk from 'chalk';
import { Storage, parsePolicy } from '@obsurve/core';
import Table from 'cli-table3';

export async function firewallCommand(action: string) {
  if (action === 'analyze') {
    console.log(chalk.bold.cyan('\n🛡️  Cardinality Firewall Analysis\n'));

    const storage = new Storage();

    // Same analysis the /api/firewall/* endpoints serve: ingested metric data points and log records
    const report = storage.getCardinalityReport();

    if (report.metrics.length === 0) {
      console.log(chalk.yellow('⚠️  No metrics found in database. Run `loop serve` and send some OTLP metrics first.\n'));
      storage.close();
      return;
    }

    console.log(chalk.gray(`Analyzing ${report.metrics.length} stored metric(s)...\n`));

    console.log(chalk.bold('Metric Cardinality Summary:\n'));

    const summaryTable = new Table({
      head: [chalk.cyan('Metric'), chalk.cyan('Current Series'), chalk.cyan('Status')],
      colWidths: [30, 20, 20],
    });

    report.metrics.forEach(metric => {
      const status = metric.currentSeries > 10000 ? chalk.red('CRITICAL') : metric.currentSeries > 1000 ? chalk.yellow('HIGH') : chalk.green('OK');
      summaryTable.push([metric.name, metric.currentSeries.toLocaleString(), status]);
    });

    console.log(summaryTable.toString());
    console.log();

    if (report.warnings.length > 0) {
      console.log(chalk.bold.yellow('⚠️  Warnings:\n'));

      report.warnings.forEach((warning, index) => {
        const icon = warning.severity === 'critical' ? '🚨' : '⚠️';
        console.log(chalk[warning.severity === 'critical' ? 'red' : 'yellow'].bold(`${index + 1}. ${icon} ${warning.severity.toUpperCase()}: ${warning.issue}`));
        console.log(chalk.gray(`   Metric: ${warning.metric}`));
        console.log(chalk.gray(`   Attribute: ${warning.attribute}`));
        console.log(chalk.cyan(`   → ${warning.recommendation}`));
        console.log();
      });
    } else {
      console.log(chalk.green('✅ No cardinality issues detected\n'));
    }

    if (report.projections.length > 0) {
      console.log(chalk.bold('📈 Projections:\n'));

      const projTable = new Table({
        head: [chalk.cyan('Metric'), chalk.cyan('Current'), chalk.cyan('Projected'), chalk.cyan('Cost Impact')],
        colWidths: [25, 15, 15, 15],
      });

      report.projections.forEach(proj => {
        projTable.push([
          proj.metric,
          proj.currentSeries.toLocaleString(),
          chalk.yellow(proj.projectedSeries.toLocaleString()),
          chalk.red(`$${proj.costImpact.toFixed(2)}/mo`),
        ]);
      });

      console.log(projTable.toString());
      console.log();
    }

    console.log(chalk.bold.cyan('💡 Recommendations:\n'));
    console.log(chalk.cyan('  • Remove high-cardinality attributes like session_id and user_email from metrics'));
    console.log(chalk.cyan('  • Use exemplars or traces to link metrics to specific sessions'));
    console.log(chalk.cyan('  • Implement sampling for high-volume metrics'));
    console.log(chalk.cyan('  • Move unbounded attributes to logs/traces only'));
    console.log();
    
    storage.close();
  }
}

export async function policyCommand(action: string, args: string[] = []) {
  const storage = new Storage();

  switch (action) {
    case 'list': {
      console.log(chalk.cyan('🛡️  Firewall Policies\n'));
      const policies = storage.listPolicies();
      if (policies.length === 0) {
        console.log(chalk.gray('No policies configured.'));
      } else {
        policies.forEach((policy) => {
          console.log(chalk.bold(policy.name));
          console.log(chalk.gray(`  ID: ${policy.id}`));
          console.log(chalk.gray(`  Condition: ${policy.condition.type}`));
          console.log(chalk.gray(`  Action: ${policy.action.type}`));
          console.log();
        });
      }
      break;
    }

    case 'add': {
      const policyFile = args[0];
      if (!policyFile) {
        console.error(chalk.red('Error: Policy file path is required.'));
        console.error(chalk.gray('Usage: loop firewall:policy add <policy-file.json>'));
        storage.close();
        process.exit(1);
      }

      try {
        const fs = await import('fs/promises');
        const raw = await fs.readFile(policyFile, 'utf-8');
        let doc: unknown;
        try {
          doc = JSON.parse(raw);
        } catch (e: any) {
          throw new Error(`invalid JSON in ${policyFile}: ${e.message}`);
        }
        const policy = parsePolicy(doc);
        storage.savePolicy(policy);
        console.log(chalk.green('✅ Policy added successfully:'));
        console.log(chalk.white(`  Name: ${policy.name}`));
        console.log(chalk.gray(`  ID: ${policy.id}`));
      } catch (error: any) {
        console.error(chalk.red(`Error: Failed to add policy - ${error.message}`));
        storage.close();
        process.exit(1);
      }
      break;
    }

    default:
      console.error(chalk.red(`Unknown policy action "${action}". Usage: loop firewall:policy <list|add> [file]`));
      storage.close();
      process.exit(1);
  }

  storage.close();
}
