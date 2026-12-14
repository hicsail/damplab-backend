import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { applyPlan, loadMigrationData, reverseLog, runMigration } from '../../src/parameter-sets/migrate-parameter-id-uniqueness';
import { planParameterIdUniqueness } from '../../src/parameter-sets/parameter-id-uniqueness.plan';
import { findParameterSetClashes } from '../../src/services/effective-parameters';

const { EJSON } = mongoose.mongo.BSON;
const { ObjectId, Double, MongoClient } = mongoose.mongo;
const COLLECTIONS = ['parametersets', 'damplabservices', 'workflownodes', 'job_versions', 'workflows', 'jobs', 'screening_runs'];
const quiet = (): void => undefined;

describe('migrate:parameter-id-uniqueness against a real Mongo', () => {
  let client: mongoose.mongo.MongoClient;
  let db: mongoose.mongo.Db;
  const gel = new ObjectId();
  const moclo = new ObjectId();
  const op1 = new ObjectId();
  const op2 = new ObjectId();
  const n1 = new ObjectId();
  const n2 = new ObjectId();
  const n3 = new ObjectId();
  const n4 = new ObjectId();
  const dump = async (): Promise<string> =>
    EJSON.stringify(Object.fromEntries(await Promise.all(COLLECTIONS.map(async (name) => [name, await db.collection(name).find({}, { promoteValues: false }).sort({ _id: 1 }).toArray()]))), {
      relaxed: false
    });

  beforeAll(async () => {
    client = await MongoClient.connect(process.env.MONGO_URI!);
    db = client.db('damplab_itest_parameter_ids');
  });
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });
  beforeEach(async () => {
    await db.dropDatabase();
    await db.collection('parametersets').insertMany([
      { _id: gel, name: 'Gel', parameters: [{ id: 'ladder', name: 'Ladder', type: 'string', price: new Double(5) }] },
      {
        _id: moclo,
        name: 'MoClo',
        parameters: [
          { id: 'ladder', name: 'Ladder', type: 'string', price: new Double(2) },
          { id: 'notes', name: 'Notes', type: 'string', showIf: { all: [{ parameterId: 'ladder', op: 'eq', value: 'x' }] } }
        ]
      }
    ]);
    await db.collection('damplabservices').insertMany([
      { _id: op1, name: 'Gel run', parameterSetIds: [gel], parameters: [] },
      {
        _id: op2,
        name: 'Golden Gate',
        parameterSetIds: [moclo],
        parameters: [{ id: 'volume', name: 'Volume', type: 'number', showIf: { parameterId: 'ladder', parameterSetId: String(moclo), op: 'eq', value: 'x' } }]
      }
    ]);
    await db.collection('workflownodes').insertMany([
      { _id: n1, id: 'rf1', service: op1, formData: [{ id: 'ladder', value: 'a' }] },
      { _id: n2, id: 'rf2', service: op1, formData: [{ id: 'ladder', value: 'b' }] },
      {
        _id: n3,
        id: 'rf3',
        service: op2,
        formData: [
          { id: 'volume', value: new Double(5) },
          { id: 'ladder', value: 'x' }
        ],
        parameterSnapshot: [{ id: 'ladder', name: 'Ladder', displayValue: 'x' }],
        reactNode: { data: { parameters: [{ id: 'ladder' }] } },
        updatedAt: new Date('2026-01-01')
      },
      // The legacy answer shape: formData is an object keyed by parameter id.
      { _id: n4, id: 'rf4', service: op2, formData: { volume: new Double(5), ladder: 'x', ladder__otherText: 'free' } }
    ]);
    const wf = new ObjectId();
    await db.collection('workflows').insertOne({ _id: wf, nodes: [n3] });
    await db.collection('jobs').insertOne({ _id: new ObjectId(), workflows: [wf] });
    await db.collection('job_versions').insertOne({
      _id: new ObjectId(),
      jobId: 'j',
      workflows: [{ nodes: [{ id: 'rf3', serviceId: String(op2), formData: [{ id: 'ladder', value: 'x' }] }] }]
    });
  });

  it('--dry leaves the database byte-for-byte unchanged (pin 10)', async () => {
    const before = await dump();
    const dir = mkdtempSync(join(tmpdir(), 'pidu-'));
    await runMigration(db, { dryRun: true, logDir: dir, log: quiet });
    expect(await dump()).toBe(before);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('apply changes only the id strings, the sets can then share an operation, and a re-run finds nothing (pins 11, 13, 15)', async () => {
    const { plan } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    const node = await db.collection('workflownodes').findOne({ _id: n3 }, { promoteValues: false });
    expect(node!.formData.map((e: any) => e.id)).toEqual(['volume', 'moclo_ladder']);
    expect(node!.formData[0].value).toBeInstanceOf(Double);
    expect(node!.reactNode.data.parameters[0].id).toBe('ladder');
    expect(node!.updatedAt).toEqual(new Date('2026-01-01'));
    const sets = await db.collection('parametersets').find({}).toArray();
    expect(findParameterSetClashes(sets as any)).toEqual([]);
    const op = await db.collection('damplabservices').findOne({ _id: op2 });
    expect(op!.parameters[0].showIf.parameterId).toBe('moclo_ladder');
    expect(plan.changes.length).toBe(6);
    // The object-shaped node's keys moved by the order-keeping pipeline update: same order, same values, same BSON types.
    const legacy = await db.collection('workflownodes').findOne({ _id: n4 }, { promoteValues: false });
    expect(Object.keys(legacy!.formData)).toEqual(['volume', 'moclo_ladder', 'moclo_ladder__otherText']);
    expect(legacy!.formData.volume).toBeInstanceOf(Double);
    expect(String(legacy!.formData.volume)).toBe(String(new Double(5)));
    const settled = await dump();
    const again = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    expect(again.plan.renames).toEqual([]);
    expect(await dump()).toBe(settled);
  });

  it('--reverse straight after apply restores every touched document byte-for-byte (pin 16)', async () => {
    const before = await dump();
    const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    const { skipped } = await reverseLog(db, logPath!, { log: quiet });
    expect(skipped).toEqual([]);
    expect(await dump()).toBe(before);
  });

  it('--reverse skips a field edited after apply and reports it (pin 16)', async () => {
    const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    await db.collection('workflownodes').updateOne({ _id: n3 }, { $set: { 'formData.1.id': 'edited_later' } });
    const { skipped } = await reverseLog(db, logPath!, { log: quiet });
    expect(skipped).toEqual([{ collection: 'workflownodes', documentId: String(n3), path: 'formData.1.id' }]);
    // The edited field stays as edited, and everything else was restored.
    const node = await db.collection('workflownodes').findOne({ _id: n3 });
    expect(node!.formData.map((e: any) => e.id)).toEqual(['volume', 'edited_later']);
    expect(node!.parameterSnapshot[0].id).toBe('ladder');
    expect((await db.collection('workflownodes').findOne({ _id: n4 }))!.formData).toHaveProperty('ladder');
    expect((await db.collection('parametersets').findOne({ _id: moclo }))!.parameters[0].id).toBe('ladder');
    expect((await db.collection('damplabservices').findOne({ _id: op2 }))!.parameters[0].showIf.parameterId).toBe('ladder');
    expect((await db.collection('job_versions').findOne({}))!.workflows[0].nodes[0].formData[0].id).toBe('ladder');
  });

  it('an object-shaped node comes back from --reverse with its types intact, byte-for-byte (F11)', async () => {
    const before = await dump();
    const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    expect(await dump()).not.toBe(before);
    await reverseLog(db, logPath!, { log: quiet });
    const legacy = await db.collection('workflownodes').findOne({ _id: n4 }, { promoteValues: false });
    expect(Object.keys(legacy!.formData)).toEqual(['volume', 'ladder', 'ladder__otherText']);
    expect(legacy!.formData.volume).toBeInstanceOf(Double);
    expect(await dump()).toBe(before);
  });

  it('an edit between plan and apply stops the run at that document and nothing after it is written (F15)', async () => {
    const plan = planParameterIdUniqueness(await loadMigrationData(db));
    await db.collection('workflownodes').updateOne({ _id: n3 }, { $set: { 'formData.1.id': 'edited_later' } });
    const afterEdit = await dump();
    const result = await applyPlan(db, plan, join(mkdtempSync(join(tmpdir(), 'pidu-')), 'log.ndjson'));
    expect(result.skipped).toEqual([{ collection: 'workflownodes', documentId: String(n3), reason: 'changed since it was read' }]);
    // Only the object-shaped node, written before n3, moved; versions, operations, sets and screening are untouched.
    const state = JSON.parse(await dump());
    const expected = JSON.parse(afterEdit);
    for (const name of COLLECTIONS.filter((c) => c !== 'workflownodes')) expect(state[name]).toEqual(expected[name]);
    expect((await db.collection('parametersets').findOne({ _id: moclo }))!.parameters[0].id).toBe('ladder');
  });

  describe('an object-shaped answer whose moved key is not last (F19)', () => {
    const n5 = new ObjectId();
    const legacyNode = {
      _id: n5,
      id: 'rf5',
      service: op2,
      formData: { ladder: 'oth', volume: new Double(5), ladder__otherText: 'free' },
      parameterSnapshot: [
        { name: 'Ladder', id: 'ladder', displayValue: 'oth' },
        { id: 'volume', name: 'Volume' }
      ]
    };
    beforeEach(async () => {
      // A third Gel answer keeps the keeper tie (3 to 3, the older set wins), so MoClo is the set renamed.
      await db.collection('workflownodes').insertMany([legacyNode, { _id: new ObjectId(), id: 'rf6', service: op1, formData: [{ id: 'ladder', value: 'c' }] }]);
    });

    it('apply keeps the key order and the BSON types; the snapshot entry keeps its field order', async () => {
      await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
      const node = await db.collection('workflownodes').findOne({ _id: n5 }, { promoteValues: false });
      expect(Object.keys(node!.formData)).toEqual(['moclo_ladder', 'volume', 'moclo_ladder__otherText']);
      expect(node!.formData.volume).toBeInstanceOf(Double);
      expect(String(node!.formData.volume)).toBe(String(new Double(5)));
      expect(Object.keys(node!.parameterSnapshot[0])).toEqual(['name', 'id', 'displayValue']);
      expect(node!.parameterSnapshot[0].id).toBe('moclo_ladder');
      expect(node!.parameterSnapshot[1]).toEqual({ id: 'volume', name: 'Volume' });
    });

    it('--reverse puts the document back byte-for-byte', async () => {
      const before = await dump();
      const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
      expect(await dump()).not.toBe(before);
      const { skipped } = await reverseLog(db, logPath!, { log: quiet });
      expect(skipped).toEqual([]);
      expect(await dump()).toBe(before);
    });

    it('--reverse skips a key move whose key was touched since, and lists it', async () => {
      const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
      await db.collection('workflownodes').updateOne({ _id: n5 }, { $set: { 'formData.ladder__otherText': 'user re-added' } });
      const { skipped } = await reverseLog(db, logPath!, { log: quiet });
      expect(skipped.map((s) => s.path)).toContain('formData.moclo_ladder__otherText');
    });
  });

  describe('answer keys containing a "." (F22) and a log folder that does not exist (F23)', () => {
    const logDirIn = (): string => mkdtempSync(join(tmpdir(), 'pidu-'));
    // Gel is the keeper (three answers); the second set holds one object-shaped answer with the shared key in the middle.
    const seed = async (sharedId: string, setName: string, paramName: string): Promise<{ node: mongoose.mongo.ObjectId }> => {
      const a = new ObjectId();
      const b = new ObjectId();
      const opA = new ObjectId();
      const opB = new ObjectId();
      const node = new ObjectId();
      await db.dropDatabase();
      await db.collection('parametersets').insertMany([
        { _id: a, name: 'Gel', parameters: [{ id: sharedId, name: paramName, type: 'string' }] },
        { _id: b, name: setName, parameters: [{ id: sharedId, name: paramName, type: 'string' }] }
      ]);
      await db.collection('damplabservices').insertMany([
        { _id: opA, name: 'Op A', parameterSetIds: [a], parameters: [] },
        { _id: opB, name: 'Op B', parameterSetIds: [b], parameters: [] }
      ]);
      await db.collection('workflownodes').insertMany([
        ...[1, 2, 3].map((i) => ({ _id: new ObjectId(), id: `a${i}`, service: opA, formData: [{ id: sharedId, value: `v${i}` }] })),
        {
          _id: node,
          id: 'b1',
          service: opB,
          formData: { [sharedId]: 'oth', volume: new Double(5), [`${sharedId}__otherText`]: 'free' },
          parameterSnapshot: [{ name: paramName, id: sharedId, displayValue: 'oth' }]
        }
      ]);
      return { node };
    };

    it('an old id with "." moves its key in place, and --reverse restores byte-for-byte', async () => {
      const { node } = await seed('conc._(ng/ul)', 'MoClo', 'Conc. (ng/uL)');
      const before = await dump();
      const { result, logPath } = await runMigration(db, { dryRun: false, logDir: logDirIn(), log: quiet });
      expect(result!.skipped).toEqual([]);
      const moved = await db.collection('workflownodes').findOne({ _id: node }, { promoteValues: false });
      expect(Object.keys(moved!.formData)).toEqual(['moclo_conc._(ng/ul)', 'volume', 'moclo_conc._(ng/ul)__otherText']);
      expect(moved!.formData.volume).toBeInstanceOf(Double);
      const { skipped } = await reverseLog(db, logPath!, { log: quiet });
      expect(skipped).toEqual([]);
      expect(await dump()).toBe(before);
    });

    it('a new id with "." is reversed too', async () => {
      const { node } = await seed('volume_(ml)', 'Pooling v1.2', 'Volume (mL)');
      const before = await dump();
      const { result, logPath } = await runMigration(db, { dryRun: false, logDir: logDirIn(), log: quiet });
      expect(result!.skipped).toEqual([]);
      const moved = await db.collection('workflownodes').findOne({ _id: node }, { promoteValues: false });
      expect(Object.keys(moved!.formData)).toEqual(['pooling_v1.2_volume_(ml)', 'volume', 'pooling_v1.2_volume_(ml)__otherText']);
      const { skipped } = await reverseLog(db, logPath!, { log: quiet });
      expect(skipped).toEqual([]);
      expect(await dump()).toBe(before);
    });

    it('--reverse still skips and lists a dotted key edited after apply', async () => {
      const { node } = await seed('volume_(ml)', 'Pooling v1.2', 'Volume (mL)');
      const { logPath } = await runMigration(db, { dryRun: false, logDir: logDirIn(), log: quiet });
      // The user re-adds the old key, so the "from" side is no longer absent.
      await db.collection('workflownodes').updateOne({ _id: node }, { $set: { formData: { 'pooling_v1.2_volume_(ml)': 'oth', 'volume_(ml)': 're-added' } } });
      const { skipped } = await reverseLog(db, logPath!, { log: quiet });
      expect(skipped.map((s) => s.path)).toContain('formData.pooling_v1.2_volume_(ml)');
    });

    it('--log-dir that does not exist is created and holds the log', async () => {
      await seed('volume_(ml)', 'MoClo', 'Volume (mL)');
      const dir = join(logDirIn(), 'not', 'yet');
      const { logPath } = await runMigration(db, { dryRun: false, logDir: dir, log: quiet });
      expect(readdirSync(dir)).toEqual([expect.stringMatching(/^parameter-id-uniqueness-.*\.ndjson$/)]);
      expect(logPath!.startsWith(dir)).toBe(true);
    });
  });
});
