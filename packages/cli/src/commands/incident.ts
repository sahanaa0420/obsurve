import chalk from 'chalk';
import { Storage, IncidentGenome, HypothesisTournament } from '@obsurve/core';

export async function incidentCommand(action: string, id: string) {
  const storage = new Storage('.obsurve/data.db');

  if (action === 'analyze') {
    const incident = storage.getIncident(id);

    if (!incident) {
      console.error(chalk.red(`Error: Incident ${id} not found`));
      process.exit(1);
    }

    console.log(chalk.bold.cyan(`\n📋 Incident Analysis: ${id}\n`));
    console.log(chalk.bold(`Title: ${incident.title}`));
    console.log(chalk.gray(`Detected: ${new Date(incident.timestamp).toISOString()}`));
    console.log(chalk.gray(`Severity: ${incident.severity.toUpperCase()}`));
    console.log();

    console.log(chalk.bold('🔍 Causal Chain:'));
    incident.causalChain.forEach((node, i) => {
      const indent = '  '.repeat(Math.min(i, 3));
      const arrow = i < incident.causalChain.length - 1 ? ' →' : '';
      console.log(chalk.gray(`${indent}${node.description}${arrow}`));
    });
    console.log();

    const allIncidents = storage.listIncidents();
    const genome = new IncidentGenome();
    const similar = genome.findSimilarIncidents(
      incident,
      allIncidents.filter(inc => inc.id !== incident.id)
    );

    if (similar.length > 0) {
      console.log(chalk.bold('🧬 Similar Incidents:'));
      similar.slice(0, 3).forEach(match => {
        console.log(chalk.cyan(`  ${match.incident.id}: ${match.incident.title}`));
        console.log(chalk.gray(`    Similarity: ${Math.round(match.similarity * 100)}%`));
      });
      console.log();
    }

    if (incident.hypotheses && incident.hypotheses.length > 0) {
      console.log(chalk.bold('🤔 Hypotheses:'));
      incident.hypotheses.forEach(hyp => {
        const icon = hyp.verified ? '✅' : '⚠️';
        console.log(chalk[hyp.verified ? 'green' : 'yellow'](`  ${icon} ${hyp.claim}`));
        console.log(chalk.gray(`     Confidence: ${Math.round(hyp.confidence * 100)}%`));
      });
      console.log();
    }

    if (incident.resolution) {
      console.log(chalk.bold.green('✅ Resolution:'));
      console.log(chalk.gray(`  ${incident.resolution.outcome}`));
      console.log();
    }
  } else if (action === 'match') {
    const incident = storage.getIncident(id);

    if (!incident) {
      console.error(chalk.red(`Error: Incident ${id} not found`));
      process.exit(1);
    }

    console.log(chalk.bold.cyan(`\n🧬 Finding Similar Incidents to ${id}\n`));

    const allIncidents = storage.listIncidents();
    const genome = new IncidentGenome();
    const similar = genome.findSimilarIncidents(
      incident,
      allIncidents.filter(inc => inc.id !== incident.id)
    );

    if (similar.length === 0) {
      console.log(chalk.yellow('No similar incidents found.'));
    } else {
      similar.forEach((match, index) => {
        console.log(chalk.bold(`${index + 1}. ${match.incident.id}: ${match.incident.title}`));
        console.log(chalk.cyan(`   Similarity: ${Math.round(match.similarity * 100)}%`));
        console.log(chalk.gray(`   Pattern: ${match.incident.fingerprint}`));
        console.log(chalk.gray(`   Date: ${new Date(match.incident.timestamp).toISOString().split('T')[0]}`));
        console.log();
      });
    }
  }

  storage.close();
}
