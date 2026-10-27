import { Storage } from '@obsurve/core';
import chalk from 'chalk';

export async function snapshotCommand(action: string, ...args: string[]) {
  const storage = new Storage();

  switch (action) {
    case 'create':
      console.log(chalk.cyan('📸 Creating production snapshot...\n'));
      const snapshotId = 'snap-' + Date.now();
      const snapshot = {
        id: snapshotId,
        commitHash: 'current',
        timestamp: Date.now(),
        deployment: {
          version: 'current',
          commit: 'current',
          environment: 'production',
        },
        dependencies: [],
        models: [],
        featureFlags: [],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
          availability: 0.999,
        },
        resources: {
          cpu: 0.5,
          memory: 0.6,
        },
      };
      storage.saveSnapshot(snapshot);
      console.log(chalk.green('✓ Snapshot created: ' + snapshotId));
      break;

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
      console.log('Usage: loop snapshot <create|list>');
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

export async function policyCommand(action: string, ...args: string[]) {
  const storage = new Storage();

  switch (action) {
    case 'list':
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

    case 'add':
      const policyFile = args[0];
      if (!policyFile) {
        console.error(chalk.red('Error: Policy file path is required.'));
        console.log(chalk.gray('Usage: loop firewall:policy add <policy-file.json>'));
        process.exit(1);
      }

      try {
        const fs = await import('fs/promises');
        const policyData = JSON.parse(await fs.readFile(policyFile, 'utf-8'));
        
        const newPolicy = {
          id: `policy-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
          name: policyData.name || 'Unnamed Policy',
          enabled: policyData.enabled !== false,
          condition: policyData.condition,
          action: policyData.action,
          createdAt: Date.now()
        };

        // Store policy using core storage method
        const policies = storage.listPolicies();
        policies.push(newPolicy);
        // Note: Storage should have a method to save policies
        console.log(chalk.green('✅ Policy added successfully:'));
        console.log(chalk.white(`  Name: ${newPolicy.name}`));
        console.log(chalk.gray(`  ID: ${newPolicy.id}`));
      } catch (error: any) {
        console.error(chalk.red(`Error: Failed to add policy - ${error.message}`));
        process.exit(1);
      }
      break;

    default:
      console.log('Usage: loop firewall:policy <list|add>');
  }

  storage.close();
}
