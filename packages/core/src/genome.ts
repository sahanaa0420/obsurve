import crypto from 'crypto';
import { CausalNode, Incident } from './types';

export class IncidentGenome {
  generateFingerprint(causalChain: CausalNode[]): string {
    const structure = this.extractStructure(causalChain);
    return crypto.createHash('sha256').update(structure).digest('hex').substring(0, 16);
  }

  private extractStructure(chain: CausalNode[]): string {
    const nodeMap = new Map(chain.map(n => [n.id, n]));
    const structure: string[] = [];

    const traverse = (nodeId: string, depth: number = 0) => {
      const node = nodeMap.get(nodeId);
      if (!node) return;

      structure.push(`${'  '.repeat(depth)}${node.type}`);
      for (const childId of node.children) {
        traverse(childId, depth + 1);
      }
    };

    const roots = chain.filter(n => !chain.some(c => c.children.includes(n.id)));
    for (const root of roots) {
      traverse(root.id);
    }

    return structure.join('\n');
  }

  calculateSimilarity(incidentA: Incident, incidentB: Incident): number {
    if (incidentA.fingerprint === incidentB.fingerprint) {
      return 1.0;
    }

    const chainA = incidentA.causalChain;
    const chainB = incidentB.causalChain;

    const typesA = new Set(chainA.map(n => n.type));
    const typesB = new Set(chainB.map(n => n.type));

    const intersection = new Set([...typesA].filter(t => typesB.has(t)));
    const union = new Set([...typesA, ...typesB]);

    const jaccardSimilarity = intersection.size / union.size;

    const structuralSimilarity = this.compareStructure(chainA, chainB);

    return (jaccardSimilarity + structuralSimilarity) / 2;
  }

  private compareStructure(chainA: CausalNode[], chainB: CausalNode[]): number {
    const edgesA = this.extractEdges(chainA);
    const edgesB = this.extractEdges(chainB);

    const intersection = edgesA.filter(e => edgesB.includes(e)).length;
    const union = new Set([...edgesA, ...edgesB]).size;

    return union > 0 ? intersection / union : 0;
  }

  private extractEdges(chain: CausalNode[]): string[] {
    const edges: string[] = [];
    for (const node of chain) {
      for (const childId of node.children) {
        const child = chain.find(n => n.id === childId);
        if (child) {
          edges.push(`${node.type}->${child.type}`);
        }
      }
    }
    return edges;
  }

  findSimilarIncidents(
    incident: Incident,
    candidates: Incident[]
  ): Array<{ incident: Incident; similarity: number }> {
    return candidates
      .map(candidate => ({
        incident: candidate,
        similarity: this.calculateSimilarity(incident, candidate),
      }))
      .filter(result => result.similarity > 0.5)
      .sort((a, b) => b.similarity - a.similarity);
  }
}
