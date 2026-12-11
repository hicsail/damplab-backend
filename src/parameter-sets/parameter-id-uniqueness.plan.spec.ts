import { findParameterSetClashes } from '../services/effective-parameters';
import { MigrationData, MigrationPlan, planParameterIdUniqueness, planRenames, withChanges } from './parameter-id-uniqueness.plan';

const oid = (n: number): string => n.toString(16).padStart(24, '0');
const GEL = oid(1);
const MOCLO = oid(2);
const data = (over: Partial<MigrationData> = {}): MigrationData => ({ parameterSets: [], services: [], nodes: [], versions: [], workflows: [], jobs: [], screeningRuns: [], ...over });
const set = (_id: string, name: string, ...parameters: any[]): any => ({ _id, name, parameters });
const op = (_id: string, name: string, parameterSetIds: string[], parameters: any[] = [], extra: Record<string, unknown> = {}): any => ({ _id, name, parameterSetIds, parameters, ...extra });
const node = (_id: string, service: string, ...ids: string[]): any => ({ _id, id: `rf-${_id}`, service, formData: ids.map((id) => ({ id, value: 'x' })) });

describe('planRenames', () => {
  const sets = [set(GEL, 'Gel', { id: 'ladder', name: 'Ladder' }), set(MOCLO, 'MoClo', { id: 'ladder', name: 'Ladder' })];
  const services = [op('op1', 'Gel electrophoresis', [GEL]), op('op2', 'Golden Gate', [MOCLO])];

  it('renames every holder but the set with the most saved answers', () => {
    const nodes = [node('n1', 'op1', 'ladder'), node('n2', 'op1', 'ladder'), node('n3', 'op2', 'ladder')];
    expect(planRenames(data({ parameterSets: sets, services, nodes }))).toEqual([
      { setId: MOCLO, setName: 'MoClo', parameterName: 'Ladder', oldId: 'ladder', newId: 'moclo_ladder', keeperSetId: GEL, keeperSetName: 'Gel', reason: 'most answers (2 vs 1)' }
    ]);
  });

  it('the busier set keeps the bare id even when it is the newer one', () => {
    const nodes = [node('n3', 'op2', 'ladder'), node('n4', 'op2', 'ladder')];
    expect(planRenames(data({ parameterSets: sets, services, nodes }))).toMatchObject([{ setId: GEL, newId: 'gel_ladder', keeperSetId: MOCLO, reason: 'most answers (2 vs 0)' }]);
  });

  it('a tie goes to the older set (lower _id), whatever order the sets are read in', () => {
    expect(planRenames(data({ parameterSets: [...sets].reverse(), services }))).toMatchObject([{ setId: MOCLO, keeperSetId: GEL, reason: 'tie at 0 answers; older set' }]);
  });

  it("counts a soft-deleted operation's answers", () => {
    const deleted = op('op2', 'Golden Gate', [MOCLO], [], { isDeleted: true });
    const nodes = [node('n3', 'op2', 'ladder')];
    expect(planRenames(data({ parameterSets: sets, services: [services[0], deleted], nodes }))).toMatchObject([{ setId: GEL }]);
  });

  it("mints past every set's ids, the own ids of operations using the set, and answer ids already on their nodes", () => {
    const other = set(oid(9), 'Other', { id: 'moclo_ladder' });
    const withOwn = op('op2', 'Golden Gate', [MOCLO], [{ id: 'moclo_ladder_2', name: 'X' }]);
    const nodes = [node('n1', 'op1', 'ladder'), node('n3', 'op2', 'moclo_ladder_3')];
    expect(planRenames(data({ parameterSets: [...sets, other], services: [services[0], withOwn], nodes }))).toMatchObject([{ setId: MOCLO, newId: 'moclo_ladder_4' }]);
  });

  it('three sets sharing an id: two renames, one keeper', () => {
    const blood = [
      set(oid(3), 'Blood', { id: 'instrument', name: 'Instrument' }),
      set(oid(4), 'Blood (New)', { id: 'instrument', name: 'Instrument' }),
      set(oid(5), 'Blood (Alt2)', { id: 'instrument', name: 'Instrument' })
    ];
    expect(planRenames(data({ parameterSets: blood })).map((r) => [r.setName, r.newId, r.keeperSetName])).toEqual([
      ['Blood (New)', 'blood_(new)_instrument', 'Blood'],
      ['Blood (Alt2)', 'blood_(alt2)_instrument', 'Blood']
    ]);
  });

  it('a nameless parameter starts from its id', () => {
    expect(planRenames(data({ parameterSets: [set(GEL, 'Gel', { id: 'ladder' }), set(MOCLO, 'MoClo', { id: 'ladder' })] }))).toMatchObject([{ newId: 'moclo_ladder', parameterName: 'ladder' }]);
  });

  it('finds nothing when no id is shared (pin 15)', () => {
    expect(planRenames(data({ parameterSets: [set(GEL, 'Gel', { id: 'gel_ladder' }), set(MOCLO, 'MoClo', { id: 'moclo_ladder' })] }))).toEqual([]);
  });
});

describe('planParameterIdUniqueness', () => {
  const PCR = oid(3);
  const gel = set(
    GEL,
    'Gel',
    {
      id: 'ladder',
      name: 'Ladder',
      type: 'dropdown',
      options: [
        { id: 'l1', name: '1kb' },
        { id: 'oth', name: 'Other' }
      ]
    },
    { id: 'stain', name: 'Stain', type: 'string', showIf: { parameterId: 'ladder', op: 'eq', optionIds: ['l1'] } }
  );
  const moclo = set(
    MOCLO,
    'MoClo',
    {
      id: 'ladder',
      name: 'Ladder',
      type: 'dropdown',
      options: [
        { id: 'm1', name: '100bp' },
        { id: 'oth', name: 'Other' }
      ]
    },
    {
      id: 'notes',
      name: 'Notes',
      type: 'string',
      showIf: {
        any: [
          { parameterId: 'ladder', op: 'eq', optionIds: ['m1'] },
          { parameterId: 'ladder', parameterSetId: GEL, op: 'eq', optionIds: ['l1'] }
        ]
      }
    }
  );
  const pcr = set(PCR, 'PCR', { id: 'cycles', name: 'Cycles', type: 'number', showIf: { parameterId: 'ladder', parameterSetId: MOCLO, op: 'eq', optionIds: ['m1'] } });
  const gelOp = op('op1', 'Gel electrophoresis', [GEL]);
  const mocloOp = op('op2', 'Golden Gate', [MOCLO], [{ id: 'volume', name: 'Volume', type: 'number', showIf: { parameterId: 'ladder', parameterSetId: MOCLO, op: 'eq', optionIds: ['m1'] } }]);
  const gelNodes = [node('n1', 'op1', 'ladder'), node('n2', 'op1', 'ladder')];
  const mocloNode = {
    _id: 'n3',
    id: 'rf3',
    service: 'op2',
    formData: [
      { id: 'volume', value: 5 },
      { id: 'ladder', value: 'oth' },
      { id: 'ladder__otherText', value: '50bp' }
    ],
    parameterSnapshot: [
      { id: 'volume', name: 'Volume', displayValue: '5' },
      { id: 'ladder', name: 'Ladder', displayValue: 'Other: 50bp' }
    ],
    reactNode: { data: { parameters: [{ id: 'ladder' }] } }
  };
  const version = {
    _id: 'v1',
    jobId: 'job2',
    workflows: [{ nodes: [{ id: 'rf3', serviceId: 'op2', formData: [{ id: 'ladder', value: 'm1' }], parameterSnapshot: [{ id: 'ladder', name: 'Ladder', displayValue: '100bp' }] }] }]
  };
  const fixture = (): MigrationData =>
    data({
      parameterSets: [gel, moclo, pcr],
      services: [gelOp, mocloOp],
      nodes: [...gelNodes, mocloNode],
      versions: [version],
      workflows: [
        { _id: 'wf1', nodes: ['n1', 'n2'] },
        { _id: 'wf2', nodes: ['n3'] }
      ],
      jobs: [
        { _id: 'job1', workflows: ['wf1'] },
        { _id: 'job2', workflows: ['wf2'] }
      ]
    });
  const rows = (plan: MigrationPlan): string[][] => plan.changes.map((c) => [c.collection, String(c.documentId), c.path, String(c.oldValue), String(c.newValue)]);

  it('rewrites exactly the renamed set’s answers, Other text, snapshots and conditions, the set itself last (pins 11, 12)', () => {
    const plan = planParameterIdUniqueness(fixture());
    expect(plan.renames.map((r) => [r.setName, r.oldId, r.newId])).toEqual([['MoClo', 'ladder', 'moclo_ladder']]);
    expect(rows(plan)).toEqual([
      ['workflownodes', 'n3', 'formData.1.id', 'ladder', 'moclo_ladder'],
      ['workflownodes', 'n3', 'formData.2.id', 'ladder__otherText', 'moclo_ladder__otherText'],
      ['workflownodes', 'n3', 'parameterSnapshot.1.id', 'ladder', 'moclo_ladder'],
      ['job_versions', 'v1', 'workflows.0.nodes.0.formData.0.id', 'ladder', 'moclo_ladder'],
      ['job_versions', 'v1', 'workflows.0.nodes.0.parameterSnapshot.0.id', 'ladder', 'moclo_ladder'],
      ['damplabservices', 'op2', 'parameters.0.showIf.parameterId', 'ladder', 'moclo_ladder'],
      ['parametersets', MOCLO, 'parameters.1.showIf.any.0.parameterId', 'ladder', 'moclo_ladder'],
      ['parametersets', MOCLO, 'parameters.0.id', 'ladder', 'moclo_ladder'],
      ['parametersets', PCR, 'parameters.0.showIf.parameterId', 'ladder', 'moclo_ladder']
    ]);
    expect(plan.counts).toEqual({ nodes: 1, versionNodes: 1, conditions: 3, screeningRuns: 0 });
    expect(plan.jobIds).toEqual(['job2']);
    expect(plan.operations).toEqual([{ id: 'op2', name: 'Golden Gate' }]);
    expect(plan.overrides).toEqual([]);
  });

  it('carries an override along: the own parameter, its conditions and its answers move together (pin 14)', () => {
    const custom = op(
      'op3',
      'MoClo custom',
      [MOCLO],
      [
        { id: 'ladder', name: 'Ladder', type: 'string' },
        { id: 'note', name: 'Note', type: 'string', showIf: { parameterId: 'ladder', op: 'eq', value: 'x' } }
      ]
    );
    const plan = planParameterIdUniqueness(data({ parameterSets: [gel, moclo], services: [gelOp, custom], nodes: [...gelNodes, node('n4', 'op3', 'ladder')] }));
    expect(plan.overrides).toEqual([{ serviceId: 'op3', serviceName: 'MoClo custom', setId: MOCLO, oldId: 'ladder', newId: 'moclo_ladder' }]);
    expect(rows(plan).filter((r) => r[0] !== 'parametersets')).toEqual([
      ['workflownodes', 'n4', 'formData.0.id', 'ladder', 'moclo_ladder'],
      ['damplabservices', 'op3', 'parameters.0.id', 'ladder', 'moclo_ladder'],
      ['damplabservices', 'op3', 'parameters.1.showIf.parameterId', 'ladder', 'moclo_ladder']
    ]);
  });

  it('rewrites the nodes of a soft-deleted operation too', () => {
    const plan = planParameterIdUniqueness(data({ parameterSets: [gel, moclo], services: [gelOp, { ...mocloOp, isDeleted: true }], nodes: [...gelNodes, mocloNode] }));
    expect(rows(plan).some((r) => r[1] === 'n3')).toBe(true);
  });

  it('lists a node whose formData is the legacy object shape, and leaves it alone', () => {
    const legacy = { _id: 'n9', id: 'rf9', service: 'op2', formData: { ladder: 'm1' } };
    const plan = planParameterIdUniqueness(data({ parameterSets: [gel, moclo], services: [gelOp, mocloOp], nodes: [...gelNodes, legacy] }));
    expect(plan.legacyNodes).toEqual(['workflownodes n9']);
    expect(rows(plan).some((r) => r[1] === 'n9')).toBe(false);
  });

  it('finds nothing to do on the data it leaves behind, and the two sets no longer clash (pins 13, 15)', () => {
    const before = fixture();
    const plan = planParameterIdUniqueness(before);
    const after: MigrationData = {
      ...before,
      parameterSets: withChanges(before.parameterSets, 'parametersets', plan.changes),
      services: withChanges(before.services, 'damplabservices', plan.changes),
      nodes: withChanges(before.nodes, 'workflownodes', plan.changes),
      versions: withChanges(before.versions, 'job_versions', plan.changes)
    };
    expect(planParameterIdUniqueness(after)).toMatchObject({ renames: [], changes: [] });
    expect(findParameterSetClashes(after.parameterSets.filter((s) => s.name !== 'PCR'))).toEqual([]);
    expect(before.parameterSets[1].parameters[0].id).toBe('ladder'); // withChanges copies, never mutates
  });
});
