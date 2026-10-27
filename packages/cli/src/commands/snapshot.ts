import { Storage, createSnapshotFromSignals, parsePolicy } from '@obsurve/core';
import chalk from 'chalk';

export async function snapshotCommand(action: string, ...args: string[]) {
  const storage = new Storage();

  switch (action) {
    case 'create': {
      console.log(chalk.cyan('📸 Creating production snapshot from stored signals...\n'));
      const snapshot = createSnapshotFromSignals(storage);
      storage.saveSnapshot(snapshot);
      console.log(chalk.green('✓ Snapshot created: ' + snapshot.id));
      console.log(chalk.gray(`  Latency p50/p95/p99: ${snapshot.metrics.latency.p50}/${snapshot.metrics.latency.p95}/${snapshot.metrics.latency.p99}ms`));
      console.log(chalk.gray(`  Error rate: ${snapshot.metrics.errorRate}  Throughput: ${snapshot.metrics.throughput}/s`));
      break;
    }

    case 'list':
      console.log(chalk.cyan('📋 Production Snapshots\n'));
      const snapshots = storage.listSnapshots(10);
      if (snapshots.length === 0) {
        console.log(chalk.gray('No snapshots found. Run `loop snapshot create` to create one.'));
      } else {
        snapshots.forEach((snap) => {
          console.log(chalk.bold(snap.id));
          console.log(chalk.gray(`  Version: ${snap.deployment.version}`));
          console.log(chalk.gray(`  Latency p99: ${snap.metrics.latency.p99}ms`));
          console.log();
        });
      }
      break;

    default:
      console.error(chalk.red(`Unknown snapshot action "${action}". Usage: loop snapshot <create|list>`));
      storage.close();
      process.exit(1);
  }

  storage.close();
}

export async function logCommand() {
  const storage = new Storage();

  console.log(chalk.cyan('📜 Production Timeline\n'));
  const snapshots = storage.listSnapshots(20);

  if (snapshots.length === 0) {
    console.log(chalk.gray('No snapshots in timeline.'));
  } else {
    snapshots.forEach((snap) => {
      console.log(`${chalk.bold(snap.id)} - ${new Date(snap.timestamp).toISOString()}`);
      console.log(chalk.gray(`  ${snap.deployment.version} | p99: ${snap.metrics.latency.p99}ms`));
    });
  }

  storage.close();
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
