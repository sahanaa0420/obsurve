import chalk from 'chalk';
import ora from 'ora';
import { Storage, DiffEngine, IncidentGenome, HypothesisTournament, LoopDetector, CardinalityFirewall } from '@obsurve/core';
import { DemoScenario } from '@obsurve/demo';

export async function demoCommand() {
  console.log(chalk.bold.cyan('\n🎬 obsurve Demo: Checkout Latency Incident\n'));

  const storage = new Storage(':memory:');
  const scenario = new DemoScenario(storage);

  const spinner = ora();

  spinner.start('Setting up baseline (deployment 816)');
  await sleep(800);
  scenario.setup();
  spinner.succeed('System healthy');
  console.log(chalk.gray('   ✓ Latency: p99 = 200ms'));
  console.log(chalk.gray('   ✓ Cache hit rate: 95%'));
  console.log(chalk.gray('   ✓ Error rate: 0.1%\n'));

  await sleep(500);

  spinner.start('Deploying v817');
  await sleep(1000);
  spinner.succeed('Deployment complete');
  console.log(chalk.gray('   ✓ Added redis@4.6.7'));
  console.log(chalk.yellow('   ⚠️  Enabled experimental_cache flag'));
  console.log(chalk.yellow('   ⚠️  Config: cache.ttl = 0 (should be 3600)\n'));

  await sleep(500);

  spinner.fail(chalk.red('Incident detected! 🚨'));
  console.log(chalk.red('   ❌ Latency spike: 200ms → 2000ms (10x)'));
  console.log(chalk.red('   ❌ SLO violation (12m 34s)'));
  console.log(chalk.red('   ❌ Throughput drop: 1000 → 850 rps\n'));

  await sleep(500);

  console.log(chalk.bold.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));

  console.log(chalk.bold('1️⃣  Running Observability Git...\n'));
  spinner.start('Diffing snapshots');
  await sleep(600);
  spinner.succeed('Diff complete');

  const diffEngine = new DiffEngine();
  const baseline = storage.getSnapshot('snapshot-816')!;
  const problematic = storage.getSnapshot('snapshot-817')!;
  const diff = diffEngine.diff(baseline, problematic);

  console.log(chalk.bold('\n   $ loop diff snapshot-816 snapshot-817\n'));
  console.log(chalk.gray('   Deployment:'));
  console.log(chalk.yellow(`     version: ${diff.deployment.old} → ${diff.deployment.new}\n`));

  console.log(chalk.gray('   Dependencies:'));
  if (diff.dependencies.added.length > 0) {
    diff.dependencies.added.forEach(dep => {
      console.log(chalk.green(`     + ${dep.name}@${dep.version}`));
    });
  }
  console.log();

  console.log(chalk.gray('   Feature Flags:'));
  diff.featureFlags.changed.forEach(flag => {
    console.log(chalk.yellow(`     ~ ${flag.name}: ${!flag.enabled} → ${flag.enabled}`));
  });
  console.log();

  console.log(chalk.gray('   Metrics:'));
  console.log(chalk.red(`     latency.p99: ${diff.metrics.latency.p99.old}ms → ${diff.metrics.latency.p99.new}ms (${diff.metrics.latency.p99.change > 0 ? '+' : ''}${diff.metrics.latency.p99.change}ms)`));
  console.log(chalk.red(`     throughput: ${diff.metrics.throughput.old} → ${diff.metrics.throughput.new} rps (${diff.metrics.throughput.change})`));
  console.log();

  await sleep(1000);

  console.log(chalk.bold.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));

  console.log(chalk.bold('2️⃣  Running Incident Genome...\n'));
  spinner.start('Analyzing causal structure');
  await sleep(800);
  spinner.succeed('Structural match found');

  const genome = new IncidentGenome();
  const incident = storage.getIncident('INC-DEMO-001')!;
  const pastIncident = storage.getIncident('INC-2024-812')!;
  const similarity = genome.calculateSimilarity(incident, pastIncident);

  console.log(chalk.bold('\n   🧬 Structural Match:\n'));
  console.log(chalk.green(`   Resembles Incident #812 (2024-09-15) — ${Math.round(similarity * 100)}% similarity`));
  console.log(chalk.cyan(`   Pattern: ${incident.fingerprint}\n`));

  console.log(chalk.gray('   Causal Chain:'));
  incident.causalChain.forEach((node, i) => {
    const arrow = i < incident.causalChain.length - 1 ? ' →' : '';
    console.log(chalk.gray(`     ${node.type}${arrow}`));
  });
  console.log();

  await sleep(1000);

  console.log(chalk.bold.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));

  console.log(chalk.bold('3️⃣  Running Hypothesis Tournament...\n'));
  spinner.start('Generating hypotheses');
  await sleep(1000);
  spinner.succeed('Tournament complete');

  const tournament = new HypothesisTournament();
  const context = {
    incident,
    snapshot: problematic,
    signals: [],
    metadata: {},
  };
  const results = await tournament.run(context);

  console.log(chalk.bold('\n   🤔 Hypothesis Results:\n'));

  results.forEach((hyp, index) => {
    if (index === 0) {
      console.log(chalk.green.bold(`   ✅ WINNER: ${hyp.claim}`));
      console.log(chalk.gray(`      Agent: ${hyp.agent}`));
      console.log(chalk.gray(`      Confidence: ${Math.round(hyp.confidence * 100)}%`));
      console.log(chalk.gray(`      Evidence:`));
      hyp.evidence.slice(0, 2).forEach(ev => {
        console.log(chalk.cyan(`        → ${ev.query}: ${JSON.stringify(ev.data).substring(0, 60)}...`));
      });
      console.log();
    } else if (index === 1) {
      console.log(chalk.yellow(`   ⚠️  Runner-up: ${hyp.claim}`));
      console.log(chalk.gray(`      Agent: ${hyp.agent}`));
      console.log(chalk.gray(`      Confidence: ${Math.round(hyp.confidence * 100)}%`));
      console.log(chalk.gray(`      Note: Likely consequence, not root cause\n`));
    } else if (index === 2) {
      console.log(chalk.red(`   ❌ Rejected: ${hyp.claim}`));
      console.log(chalk.gray(`      Agent: ${hyp.agent}`));
      console.log(chalk.gray(`      Confidence: ${Math.round(hyp.confidence * 100)}%`));
      console.log(chalk.gray(`      Reason: Insufficient evidence\n`));
    }
  });

  await sleep(1000);

  console.log(chalk.bold.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));

  console.log(chalk.bold('4️⃣  Analyzing AI Agent Trace...\n'));
  spinner.start('Detecting loops');
  await sleep(700);

  const agentTrace = storage.getAgentTrace('TRACE-DEMO-001')!;
  const loopDetector = new LoopDetector();
  loopDetector.calculateMetrics(agentTrace);

  spinner.warn('Loops detected!');

  console.log(chalk.bold('\n   🤖 Agent Flight Recorder:\n'));
  console.log(chalk.gray(`   Goal: ${agentTrace.goal}`));
  console.log(chalk.gray(`   Model: ${agentTrace.model}`));
  console.log(chalk.gray(`   Total spans: ${agentTrace.spans.length}\n`));

  console.log(chalk.yellow.bold('   ⚠️  LOOP DETECTED: Retrieval Loop\n'));
  const loop = agentTrace.loops[0];
  console.log(chalk.gray(`   Type: ${loop.type}`));
  console.log(chalk.gray(`   Description: ${loop.description}`));
  console.log(chalk.gray(`   Iterations: ${loop.iterations}`));
  console.log(chalk.red(`   Wasted tokens: ${loop.wastedTokens.toLocaleString()}`));
  console.log(chalk.red(`   Wasted cost: $${(loop.wastedTokens * 0.00003).toFixed(2)}\n`));

  console.log(chalk.gray('   Metrics:'));
  console.log(chalk.gray(`     Total tokens: ${agentTrace.metrics.totalTokens.toLocaleString()}`));
  console.log(chalk.red(`     Wasted tokens: ${agentTrace.metrics.wastedTokens.toLocaleString()}`));
  console.log(chalk.gray(`     Total cost: $${agentTrace.metrics.totalCost.toFixed(2)}`));
  console.log(chalk.red(`     Wasted cost: $${agentTrace.metrics.wastedCost.toFixed(2)}`));
  console.log();

  await sleep(1000);

  console.log(chalk.bold.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));

  console.log(chalk.bold('5️⃣  Running Cardinality Firewall...\n'));
  spinner.start('Analyzing telemetry');
  await sleep(600);

  const firewall = new CardinalityFirewall();
  const mockMetrics: Array<{ name: string; attributes: Record<string, string>; value: number; timestamp: number }> = [
    { name: 'http.request.duration', attributes: { method: 'GET', endpoint: '/checkout', cache_key: `key-${Math.random()}` }, value: 250, timestamp: Date.now() },
    { name: 'http.request.duration', attributes: { method: 'POST', endpoint: '/checkout', cache_key: `key-${Math.random()}` }, value: 300, timestamp: Date.now() },
    { name: 'cache.operations', attributes: { operation: 'get', cache_key: `session-${Math.random()}` }, value: 1, timestamp: Date.now() },
  ];

  for (let i = 0; i < 50; i++) {
    mockMetrics.push({
      name: 'http.request.duration',
      attributes: { method: 'GET', endpoint: '/api/data', cache_key: `key-${i}`, user_email: `user${i}@example.com` },
      value: Math.random() * 500,
      timestamp: Date.now(),
    });
  }

  const report = firewall.analyze(mockMetrics);

  spinner.warn('Cardinality issues detected');

  console.log(chalk.bold('\n   🛡️  Cardinality Firewall Report:\n'));

  report.warnings.slice(0, 2).forEach(warning => {
    const icon = warning.severity === 'critical' ? '🚨' : '⚠️';
    console.log(chalk[warning.severity === 'critical' ? 'red' : 'yellow'].bold(`   ${icon} ${warning.severity.toUpperCase()}: ${warning.issue}`));
    console.log(chalk.gray(`      Metric: ${warning.metric}`));
    console.log(chalk.gray(`      Attribute: ${warning.attribute}`));
    console.log(chalk.cyan(`      Recommendation: ${warning.recommendation}\n`));
  });

  console.log(chalk.bold.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n'));

  console.log(chalk.bold.green('✨ Demo Complete!\n'));
  console.log(chalk.gray('Explore more with:'));
  console.log(chalk.cyan('  loop incident:analyze INC-DEMO-001'));
  console.log(chalk.cyan('  loop agent:analyze TRACE-DEMO-001'));
  console.log(chalk.cyan('  loop diff snapshot-816 snapshot-817'));
  console.log();

  storage.close();
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
