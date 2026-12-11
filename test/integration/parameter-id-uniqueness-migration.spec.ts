import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { reverseLog, runMigration } from '../../src/parameter-sets/migrate-parameter-id-uniqueness';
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
      }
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
    await runMigration(db, { dryRun: true, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    expect(await dump()).toBe(before);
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
    expect((await db.collection('parametersets').findOne({ _id: moclo }))!.parameters[0].id).toBe('ladder');
  });
});
