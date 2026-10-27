import chalk from 'chalk';
import { Storage, DiffEngine } from '@obsurve/core';
import Table from 'cli-table3';

export async function diffCommand(snapshotA: string, snapshotB: string) {
  const storage = new Storage('.obsurve/data.db');

  const snapA = storage.getSnapshot(snapshotA);
  const snapB = storage.getSnapshot(snapshotB);

  if (!snapA || !snapB) {
    console.error(chalk.red(`Error: Snapshot not found`));
    if (!snapA) console.error(chalk.red(`  Missing: ${snapshotA}`));
    if (!snapB) console.error(chalk.red(`  Missing: ${snapshotB}`));
    process.exit(1);
  }

  console.log(chalk.bold.cyan(`\n📊 Snapshot Diff: ${snapshotA} → ${snapshotB}\n`));

  const diffEngine = new DiffEngine();
  const diff = diffEngine.diff(snapA, snapB);

  if (diff.deployment.versionChanged) {
    console.log(chalk.bold('Deployment:'));
    console.log(chalk.yellow(`  version: ${diff.deployment.old} → ${diff.deployment.new}\n`));
  }

  if (diff.dependencies.added.length > 0 || diff.dependencies.updated.length > 0 || diff.dependencies.removed.length > 0) {
    console.log(chalk.bold('Dependencies:'));
    diff.dependencies.added.forEach(dep => {
      console.log(chalk.green(`  + ${dep.name}@${dep.version}`));
    });
    diff.dependencies.updated.forEach(dep => {
      console.log(chalk.yellow(`  ~ ${dep.name}: ${dep.previous} → ${dep.version}`));
    });
    diff.dependencies.removed.forEach(dep => {
      console.log(chalk.red(`  - ${dep.name}@${dep.version}`));
    });
    console.log();
  }

  if (diff.featureFlags.added.length > 0 || diff.featureFlags.changed.length > 0 || diff.featureFlags.removed.length > 0) {
    console.log(chalk.bold('Feature Flags:'));
    diff.featureFlags.added.forEach(flag => {
      console.log(chalk.green(`  + ${flag.name}: ${flag.enabled}`));
    });
    diff.featureFlags.changed.forEach(flag => {
      console.log(chalk.yellow(`  ~ ${flag.name}: ${!flag.enabled} → ${flag.enabled}`));
    });
    diff.featureFlags.removed.forEach(flag => {
      console.log(chalk.red(`  - ${flag.name}`));
    });
    console.log();
  }

  console.log(chalk.bold('Metrics:'));
  const metricsTable = new Table({
    head: [chalk.cyan('Metric'), chalk.cyan('Before'), chalk.cyan('After'), chalk.cyan('Change')],
    colWidths: [25, 15, 15, 15],
  });

  const formatChange = (change: number, unit: string = '', inverse: boolean = false) => {
    const isNegative = inverse ? change > 0 : change < 0;
    const color = isNegative ? chalk.green : chalk.red;
    const sign = change > 0 ? '+' : '';
    return color(`${sign}${change.toFixed(2)}${unit}`);
  };

  metricsTable.push(
    ['latency.p50', `${diff.metrics.latency.p50.old}ms`, `${diff.metrics.latency.p50.new}ms`, formatChange(diff.metrics.latency.p50.change, 'ms')],
    ['latency.p95', `${diff.metrics.latency.p95.old}ms`, `${diff.metrics.latency.p95.new}ms`, formatChange(diff.metrics.latency.p95.change, 'ms')],
    ['latency.p99', `${diff.metrics.latency.p99.old}ms`, `${diff.metrics.latency.p99.new}ms`, formatChange(diff.metrics.latency.p99.change, 'ms')],
    ['error_rate', `${(diff.metrics.errorRate.old * 100).toFixed(2)}%`, `${(diff.metrics.errorRate.new * 100).toFixed(2)}%`, formatChange(diff.metrics.errorRate.change * 100, '%')],
    ['throughput', `${diff.metrics.throughput.old}/s`, `${diff.metrics.throughput.new}/s`, formatChange(diff.metrics.throughput.change, '/s', true)]
  );

  console.log(metricsTable.toString());
  console.log();

  console.log(chalk.bold('Resources:'));
  const resourceTable = new Table({
    head: [chalk.cyan('Resource'), chalk.cyan('Before'), chalk.cyan('After'), chalk.cyan('Change')],
    colWidths: [25, 15, 15, 15],
  });

  resourceTable.push(
    ['cpu', `${(diff.resources.cpu.old * 100).toFixed(1)}%`, `${(diff.resources.cpu.new * 100).toFixed(1)}%`, formatChange(diff.resources.cpu.change * 100, '%')],
    ['memory', `${(diff.resources.memory.old * 100).toFixed(1)}%`, `${(diff.resources.memory.new * 100).toFixed(1)}%`, formatChange(diff.resources.memory.change * 100, '%')]
  );

  console.log(resourceTable.toString());
  console.log();

  storage.close();
}
