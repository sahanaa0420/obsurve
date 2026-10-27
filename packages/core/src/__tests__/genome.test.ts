import { IncidentGenome } from '../genome';
import { Incident, CausalNode } from '../types';

describe('IncidentGenome', () => {
  const genome = new IncidentGenome();

  const createIncident = (id: string, chain: CausalNode[]): Incident => ({
    id,
    title: `Incident ${id}`,
    timestamp: Date.now(),
    severity: 'high',
    fingerprint: genome.generateFingerprint(chain),
    causalChain: chain,
    hypotheses: [],
  });

  const chainA: CausalNode[] = [
    { id: '1', type: 'deployment', description: 'Deploy', children: ['2'], evidence: [] },
    { id: '2', type: 'cache_miss', description: 'Cache miss', children: ['3'], evidence: [] },
    { id: '3', type: 'latency', description: 'Latency', children: [], evidence: [] },
  ];

  const chainB: CausalNode[] = [
    { id: '1', type: 'deployment', description: 'Deploy', children: ['2'], evidence: [] },
    { id: '2', type: 'cache_miss', description: 'Cache miss', children: ['3'], evidence: [] },
    { id: '3', type: 'latency', description: 'Latency', children: [], evidence: [] },
  ];

  const chainC: CausalNode[] = [
    { id: '1', type: 'deployment', description: 'Deploy', children: ['2'], evidence: [] },
    { id: '2', type: 'memory_leak', description: 'Memory', children: ['3'], evidence: [] },
    { id: '3', type: 'oom', description: 'OOM', children: [], evidence: [] },
  ];

  it('should generate consistent fingerprints for identical structures', () => {
    const fp1 = genome.generateFingerprint(chainA);
    const fp2 = genome.generateFingerprint(chainB);
    expect(fp1).toBe(fp2);
  });

  it('should generate different fingerprints for different structures', () => {
    const fp1 = genome.generateFingerprint(chainA);
    const fp2 = genome.generateFingerprint(chainC);
    expect(fp1).not.toBe(fp2);
  });

  it('should calculate high similarity for identical chains', () => {
    const incidentA = createIncident('INC-1', chainA);
    const incidentB = createIncident('INC-2', chainB);
    const similarity = genome.calculateSimilarity(incidentA, incidentB);
    expect(similarity).toBe(1.0);
  });

  it('should calculate lower similarity for different chains', () => {
    const incidentA = createIncident('INC-1', chainA);
    const incidentC = createIncident('INC-3', chainC);
    const similarity = genome.calculateSimilarity(incidentA, incidentC);
    expect(similarity).toBeLessThan(0.7);
  });

  it('should find similar incidents', () => {
    const target = createIncident('INC-1', chainA);
    const candidates = [
      createIncident('INC-2', chainB),
      createIncident('INC-3', chainC),
    ];

    const similar = genome.findSimilarIncidents(target, candidates);
    expect(similar).toHaveLength(1);
    expect(similar[0].incident.id).toBe('INC-2');
    expect(similar[0].similarity).toBe(1.0);
  });
});
