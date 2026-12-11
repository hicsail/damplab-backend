import { MigrationData, planRenames } from './parameter-id-uniqueness.plan';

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
