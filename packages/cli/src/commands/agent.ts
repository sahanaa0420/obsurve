import chalk from 'chalk';
import { Storage, LoopDetector } from '@obsurve/core';
import Table from 'cli-table3';

export async function agentCommand(action: string, traceId: string) {
  const storage = new Storage('.obsurve/data.db');

  if (action === 'analyze') {
    const trace = storage.getAgentTrace(traceId);

    if (!trace) {
      console.error(chalk.red(`Error: Agent trace ${traceId} not found`));
      process.exit(1);
    }

    const loopDetector = new LoopDetector();
    loopDetector.calculateMetrics(trace);

    console.log(chalk.bold.cyan(`\n🤖 Agent Trace Analysis: ${traceId}\n`));

    console.log(chalk.bold('Agent Details:'));
    console.log(chalk.gray(`  Goal: ${trace.goal}`));
    console.log(chalk.gray(`  Agent ID: ${trace.agentId}`));
    console.log(chalk.gray(`  Model: ${trace.model}`));
    console.log(chalk.gray(`  Duration: ${(trace.metrics.duration / 1000).toFixed(2)}s`));
    console.log();

    console.log(chalk.bold('Plan:'));
    trace.plan.forEach((step, i) => {
      console.log(chalk.gray(`  ${i + 1}. ${step}`));
    });
    console.log();

    console.log(chalk.bold('Execution Metrics:'));
    const metricsTable = new Table({
      head: [chalk.cyan('Metric'), chalk.cyan('Value')],
      colWidths: [30, 20],
    });

    metricsTable.push(
      ['Total Spans', trace.spans.length.toString()],
      ['Total Tokens', trace.metrics.totalTokens.toLocaleString()],
      ['Wasted Tokens', chalk.red(trace.metrics.wastedTokens.toLocaleString())],
      ['Total Cost', `$${trace.metrics.totalCost.toFixed(4)}`],
      ['Wasted Cost', chalk.red(`$${trace.metrics.wastedCost.toFixed(4)}`)],
      ['Efficiency', `${Math.round((1 - trace.metrics.wastedTokens / trace.metrics.totalTokens) * 100)}%`]
    );

    console.log(metricsTable.toString());
    console.log();

    if (trace.loops.length > 0) {
      console.log(chalk.bold.yellow('⚠️  Loops Detected:\n'));

      trace.loops.forEach((loop, index) => {
        const icon = loop.type === 'context_explosion' ? '💥' : loop.type === 'retrieval' ? '🔄' : '🔁';
        console.log(chalk.yellow.bold(`${index + 1}. ${icon} ${loop.type.toUpperCase()}`));
        console.log(chalk.gray(`   Description: ${loop.description}`));
        console.log(chalk.gray(`   Iterations: ${loop.iterations}`));
        console.log(chalk.red(`   Wasted Tokens: ${loop.wastedTokens.toLocaleString()}`));
        console.log(chalk.red(`   Wasted Cost: $${(loop.wastedTokens * 0.00003).toFixed(4)}`));
        console.log(chalk.gray(`   Affected Spans: ${loop.spans.length}`));
        console.log();
      });

      console.log(chalk.bold.cyan('💡 Recommendations:\n'));
      trace.loops.forEach((loop, index) => {
        if (loop.type === 'tool_call') {
          console.log(chalk.cyan(`  ${index + 1}. Cache tool call results to avoid redundant executions`));
        } else if (loop.type === 'retrieval') {
          console.log(chalk.cyan(`  ${index + 1}. Implement retrieval caching or combine queries`));
        } else if (loop.type === 'retry') {
          console.log(chalk.cyan(`  ${index + 1}. Add exponential backoff or circuit breaker pattern`));
        } else if (loop.type === 'context_explosion') {
          console.log(chalk.cyan(`  ${index + 1}. Implement context pruning or summarization`));
        }
      });
      console.log();
    } else {
      console.log(chalk.green.bold('✅ No loops detected - agent executed efficiently!\n'));
    }

    console.log(chalk.bold('Span Breakdown:'));
    const spanTypes = trace.spans.reduce((acc, span) => {
      acc[span.type] = (acc[span.type] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    Object.entries(spanTypes).forEach(([type, count]) => {
      console.log(chalk.gray(`  ${type}: ${count}`));
    });
    console.log();
  }

  storage.close();
}
