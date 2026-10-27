import chalk from 'chalk';
import { CardinalityFirewall } from '@obsurve/core';
import Table from 'cli-table3';

export async function firewallCommand(action: string) {
  if (action === 'analyze') {
    console.log(chalk.bold.cyan('\n🛡️  Cardinality Firewall Analysis\n'));

    const firewall = new CardinalityFirewall();

    const mockMetrics = [];
    for (let i = 0; i < 100; i++) {
      mockMetrics.push({
        name: 'http.request.duration',
        attributes: {
          method: Math.random() > 0.5 ? 'GET' : 'POST',
          endpoint: ['/api/users', '/api/products', '/checkout', '/search'][Math.floor(Math.random() * 4)],
          session_id: `session-${Math.floor(Math.random() * 10000)}`,
          user_id: `user-${Math.floor(Math.random() * 1000)}`,
        },
        value: Math.random() * 500,
        timestamp: Date.now(),
      });
    }

    for (let i = 0; i < 50; i++) {
      mockMetrics.push({
        name: 'cache.operations',
        attributes: {
          operation: Math.random() > 0.5 ? 'get' : 'set',
          cache_key: `key-${i}`,
          user_email: `user${i}@example.com`,
        },
        value: 1,
        timestamp: Date.now(),
      });
    }

    console.log(chalk.gray('Analyzing telemetry stream...\n'));

    const report = firewall.analyze(mockMetrics);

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
  }
}
