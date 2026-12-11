import { computeAnswersFingerprint, computeScreeningFingerprint, FlaggedAnswer, nodeFlaggedAnswers, screeningCustomerDetails } from '../job/screening-fingerprint.util';
import { planParameterIdUniqueness } from './parameter-id-uniqueness.plan';

const oid = (n: number): string => n.toString(16).padStart(24, '0');
const CLONING = oid(1);
const ASSEMBLY = oid(2);
const insert = { id: 'insert', name: 'Insert', type: 'string', screening: true };
const job = { _id: 'jobB', workflows: ['wfB'], email: 'c@bu.test', username: 'Cara', institute: 'BU' };
const answersFor = (paramId: string): FlaggedAnswer[] => nodeFlaggedAnswers('rfA', [{ ...insert, id: paramId }], [{ id: paramId, value: 'ATGC' }]);
const base = (runs: any[], flagged = true): any => ({
  parameterSets: [
    { _id: CLONING, name: 'Cloning', parameters: [insert] },
    { _id: ASSEMBLY, name: 'Assembly', parameters: [{ ...insert, screening: flagged }] }
  ],
  services: [
    { _id: 'op1', name: 'Clone', parameterSetIds: [CLONING], parameters: [] },
    { _id: 'op2', name: 'Assemble', parameterSetIds: [ASSEMBLY], parameters: [] }
  ],
  nodes: [
    { _id: 'n1', id: 'rf1', service: 'op1', formData: [{ id: 'insert', value: 'GG' }] },
    { _id: 'n2', id: 'rf2', service: 'op1', formData: [{ id: 'insert', value: 'CC' }] },
    { _id: 'nA', id: 'rfA', service: 'op2', formData: [{ id: 'insert', value: 'ATGC' }] }
  ],
  versions: [],
  workflows: [{ _id: 'wfB', nodes: ['nA'] }],
  jobs: [job],
  screeningRuns: runs
});

describe('screening runs across the rename (pin 12)', () => {
  it('restamps a v2 run and a legacy run whose fingerprints reproduced, and leaves an already stale one', () => {
    expect(answersFor('insert')).not.toEqual([]);
    const runs = [
      { _id: 'r1', jobId: 'jobB', fingerprint: computeAnswersFingerprint(answersFor('insert')), fingerprintVersion: 2 },
      { _id: 'r2', jobId: 'jobB', fingerprint: computeScreeningFingerprint(answersFor('insert'), screeningCustomerDetails(job as any)), fingerprintVersion: null },
      { _id: 'r3', jobId: 'jobB', fingerprint: 'deadbeef', fingerprintVersion: 2 }
    ];
    const plan = planParameterIdUniqueness(base(runs));
    expect(plan.renames.map((r) => r.newId)).toEqual(['assembly_insert']);
    expect(plan.changes.filter((c) => c.collection === 'screening_runs')).toEqual([
      { collection: 'screening_runs', documentId: 'r1', path: 'fingerprint', oldValue: runs[0].fingerprint, newValue: computeAnswersFingerprint(answersFor('assembly_insert')) },
      {
        collection: 'screening_runs',
        documentId: 'r2',
        path: 'fingerprint',
        oldValue: runs[1].fingerprint,
        newValue: computeScreeningFingerprint(answersFor('assembly_insert'), screeningCustomerDetails(job as any))
      }
    ]);
    expect(plan.counts.screeningRuns).toBe(2);
    expect(plan.screeningRunsNotRestamped).toEqual(['r3']);
    // Written before the sets: screening_runs sits between job_versions and damplabservices.
    expect([...new Set(plan.changes.map((c) => c.collection))]).toEqual(['workflownodes', 'screening_runs', 'parametersets']);
  });

  it('changes no run when the renamed parameter is not flagged', () => {
    const runs = [{ _id: 'r1', jobId: 'jobB', fingerprint: computeAnswersFingerprint([]), fingerprintVersion: 2 }];
    const plan = planParameterIdUniqueness(base(runs, false));
    expect(plan.changes.filter((c) => c.collection === 'screening_runs')).toEqual([]);
    expect(plan.screeningRunsNotRestamped).toEqual([]);
  });
});
