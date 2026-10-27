import { Storage } from '@obsurve/core';
import chalk from 'chalk';

export async function snapshotCommand(action: string, ...args: string[]) {
  const storage = new Storage();

  switch (action) {
    case 'create':
      console.log(chalk.cyan('📸 Creating production snapshot...\n'));
      
      // Create a snapshot with current data
      const snapshotId = `snap-${Date.now()}`;
      const snapshot = {
        id: snapshotId,
        commitHash: process.env.GIT_COMMIT || 'unknown',
        timestamp: Date.now(),
        deployment: {
          version: process.env.VERSION || 'dev',
          commit: process.env.GIT_COMMIT || 'unknown',
          environment: process.env.ENVIRONMENT || 'development',
        },
        dependencies: [],
        models: [],
        featureFlags: [],
        metrics: {
          latency: { p50: 0, p95: 0, p99: 0 },
          errorRate: 0,
          throughput: 0,
          availability: 1.0,
        },
        resources: {
          cpu: 0,
          memory: 0,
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

export async function policyCommand(action: string, argsOrCmd: any, ...rest: any[]) {
  const storage = new Storage();
  
  // Commander passes a Command object as the last argument when using [args...]
  // Extract the actual arguments
  const args: string[] = Array.isArray(argsOrCmd) ? argsOrCmd : (argsOrCmd && typeof argsOrCmd === 'string' ? [argsOrCmd, ...rest.filter(x => typeof x === 'string')] : []);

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
      if (args.length < 2) {
        console.log(chalk.red('Usage: loop firewall:policy add <name> <condition-type> [threshold]'));
        console.log(chalk.gray('Example: loop firewall:policy add "Block PII" pii'));
        console.log(chalk.gray('Example: loop firewall:policy add "High Cardinality" cardinality 1000'));
        break;
      }
      
      const policyName = args[0];
      const conditionType = args[1] as 'cardinality' | 'pii' | 'cost' | 'pattern';
      const threshold = args[2] ? parseInt(args[2]) : undefined;
      
      // Validate condition type
      const validTypes = ['cardinality', 'pii', 'cost', 'pattern'];
      if (!validTypes.includes(conditionType)) {
        console.log(chalk.red(`Invalid condition type: ${conditionType}`));
        console.log(chalk.gray(`Valid types: ${validTypes.join(', ')}`));
        break;
      }
      
      const policyId = `policy-${Date.now()}`;
      const actionType = conditionType === 'pii' ? 'redact' : 'sample';
      const policy = {
        id: policyId,
        name: policyName,
        condition: {
          type: conditionType,
          threshold: threshold,
        },
        action: {
          type: actionType as 'drop' | 'sample' | 'redact' | 'alert',
          rate: 0.1,
        },
      };
      
      storage.savePolicy(policy);
      console.log(chalk.green(`✓ Policy created: ${policyId}`));
      console.log(chalk.gray(`  Name: ${policyName}`));
      console.log(chalk.gray(`  Condition: ${conditionType}${threshold ? ` (threshold: ${threshold})` : ''}`));
      console.log(chalk.gray(`  Action: ${policy.action.type}`));
      break;

    default:
      console.log('Usage: loop firewall:policy <list|add>');
  }

  storage.close();
}
