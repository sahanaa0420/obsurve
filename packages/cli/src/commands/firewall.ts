import chalk from 'chalk';
import { CardinalityFirewall, Storage } from '@obsurve/core';
import Table from 'cli-table3';

export async function firewallCommand(action: string) {
  if (action === 'analyze') {
    console.log(chalk.bold.cyan('\n🛡️  Cardinality Firewall Analysis\n'));

    const storage = new Storage();
    const firewall = new CardinalityFirewall();

    // Fetch stored metrics from the database
    const signals = storage.getSignals('metric', 1000);
    
    const metricsData = signals.map(signal => {
      const data = signal.data as any;
      return {
        name: data.name || 'unknown',
        attributes: data.attributes || {},
        value: data.value || 0,
        timestamp: signal.timestamp,
      };
    }).filter(m => m.name !== 'unknown');
    
    if (metricsData.length === 0) {
      console.log(chalk.yellow('⚠️  No metrics found in database. Run `loop serve` and send some OTLP metrics first.\n'));
      storage.close();
      return;
    }

    console.log(chalk.gray(`Analyzing ${metricsData.length} stored metrics...\n`));

    const report = firewall.analyze(metricsData);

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
