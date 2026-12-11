import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyPlan, formatReport, loadMigrationData, parseMigrationFlags, reverseLog, runMigration } from './migrate-parameter-id-uniqueness';
import { planParameterIdUniqueness } from './parameter-id-uniqueness.plan';

const getAt = (doc: any, path: string): unknown => path.split('.').reduce((at: any, k) => (at == null ? undefined : at[k]), doc);
const setAt = (doc: any, path: string, value: unknown): void => {
  const keys = path.split('.');
  const last = keys.pop()!;
  keys.reduce((at: any, k) => at[k], doc)[last] = value;
};
class FakeCollection {
  constructor(readonly documents: any[]) {}
  find(): { toArray: () => Promise<any[]> } {
    return { toArray: async () => this.documents.map((d) => JSON.parse(JSON.stringify(d))) };
  }
  private matches(doc: any, filter: Record<string, unknown>): boolean {
    return Object.entries(filter).every(([path, want]) => (path === '_id' ? String(doc._id) === String(want) : JSON.stringify(getAt(doc, path)) === JSON.stringify(want)));
  }
  async updateOne(filter: Record<string, unknown>, update: { $set: Record<string, unknown> }): Promise<{ matchedCount: number }> {
    const doc = this.documents.find((d) => this.matches(d, filter));
    if (!doc) return { matchedCount: 0 };
    for (const [path, value] of Object.entries(update.$set)) setAt(doc, path, value);
    return { matchedCount: 1 };
  }
  async countDocuments(filter: Record<string, unknown>): Promise<number> {
    return this.documents.filter((d) => this.matches(d, filter)).length;
  }
}
const oid = (n: number): string => n.toString(16).padStart(24, '0');
const fixture = (): Record<string, any[]> => ({
  parametersets: [
    { _id: oid(1), name: 'Gel', parameters: [{ id: 'ladder', name: 'Ladder', type: 'string' }] },
    {
      _id: oid(2),
      name: 'MoClo',
      parameters: [
        { id: 'ladder', name: 'Ladder', type: 'string' },
        { id: 'notes', name: 'Notes', type: 'string', showIf: { parameterId: 'ladder', op: 'eq', value: 'x' } }
      ]
    }
  ],
  damplabservices: [
    { _id: 'op1', name: 'Gel run', parameterSetIds: [oid(1)], parameters: [] },
    { _id: 'op2', name: 'Golden Gate', parameterSetIds: [oid(2)], parameters: [] }
  ],
  workflownodes: [
    { _id: 'n1', id: 'rf1', service: 'op1', formData: [{ id: 'ladder', value: 'a' }] },
    { _id: 'n2', id: 'rf2', service: 'op1', formData: [{ id: 'ladder', value: 'b' }] },
    { _id: 'n3', id: 'rf3', service: 'op2', formData: [{ id: 'ladder', value: 'x' }], parameterSnapshot: [{ id: 'ladder', name: 'Ladder', displayValue: 'x' }] }
  ],
  job_versions: [],
  workflows: [{ _id: 'wf2', nodes: ['n3'] }],
  jobs: [{ _id: 'job2', workflows: ['wf2'] }],
  screening_runs: []
});
const fakeDb = (fixtures: Record<string, any[]>, databaseName = 'damplab-test'): any => {
  const collections = Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, new FakeCollection(v)]));
  return { databaseName, collections, collection: (name: string) => collections[name] ?? (collections[name] = new FakeCollection([])) };
};
const snapshot = (db: any): string => JSON.stringify(Object.fromEntries(Object.entries(db.collections).map(([k, c]: [string, any]) => [k, c.documents])));
const quiet = (): void => undefined;

describe('parseMigrationFlags', () => {
  it('reads --dry and --reverse <log>, refusing anything else', () => {
    expect(parseMigrationFlags([])).toEqual({ dryRun: false });
    expect(parseMigrationFlags(['--dry'])).toEqual({ dryRun: true });
    expect(parseMigrationFlags(['--reverse', 'x.ndjson'])).toEqual({ dryRun: false, reverse: 'x.ndjson' });
    expect(parseMigrationFlags(['--reverse', 'x.ndjson', '--dry'])).toEqual({ dryRun: true, reverse: 'x.ndjson' });
    expect(() => parseMigrationFlags(['--reverse'])).toThrow(/needs the path/);
    expect(() => parseMigrationFlags(['--verify'])).toThrow(/Unknown flag/);
  });
});

describe('migrate:parameter-id-uniqueness', () => {
  it('--dry reports the renames, keepers and counts and writes nothing, not even a log (pin 10)', async () => {
    const db = fakeDb(fixture());
    const before = snapshot(db);
    const dir = mkdtempSync(join(tmpdir(), 'pidu-'));
    const lines: string[] = [];
    await runMigration(db, { dryRun: true, logDir: dir, log: (l) => lines.push(l) });
    expect(snapshot(db)).toBe(before);
    expect(readdirSync(dir)).toEqual([]);
    expect(lines).toContain('  "ladder" in "MoClo" → moclo_ladder (keeper "Gel": most answers (2 vs 1))');
    expect(lines).toContain('Jobs: job2');
  });

  it('applies, logs every changed field, and a second run finds nothing (pins 11, 15, 16)', async () => {
    const db = fakeDb(fixture());
    const dir = mkdtempSync(join(tmpdir(), 'pidu-'));
    const { plan, logPath } = await runMigration(db, { dryRun: false, logDir: dir, log: quiet });
    expect(db.collections.workflownodes.documents[2].formData[0].id).toBe('moclo_ladder');
    expect(db.collections.workflownodes.documents[2].parameterSnapshot[0].id).toBe('moclo_ladder');
    expect(db.collections.parametersets.documents[1].parameters.map((p: any) => p.id)).toEqual(['moclo_ladder', 'notes']);
    expect(db.collections.parametersets.documents[1].parameters[1].showIf.parameterId).toBe('moclo_ladder');
    const lines = readFileSync(logPath!, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ kind: 'header', database: 'damplab-test' });
    expect(lines.slice(1).map((l) => l.path)).toEqual(plan.changes.map((c) => c.path));
    const again = await runMigration(db, { dryRun: false, logDir: dir, log: quiet });
    expect(again.plan.renames).toEqual([]);
    expect(again.logPath).toBeUndefined();
  });

  it('skips a document changed between plan and write, and leaves it out of the log', async () => {
    const db = fakeDb(fixture());
    const plan = planParameterIdUniqueness(await loadMigrationData(db));
    db.collections.workflownodes.documents[2].formData[0].id = 'edited';
    const logPath = join(mkdtempSync(join(tmpdir(), 'pidu-')), 'log.ndjson');
    const result = await applyPlan(db, plan, logPath);
    expect(result.skipped).toEqual([{ collection: 'workflownodes', documentId: 'n3', reason: 'changed since it was read' }]);
    expect(readFileSync(logPath, 'utf8')).not.toContain('"n3"');
  });

  it('--reverse straight after apply restores every touched document exactly (pin 16)', async () => {
    const db = fakeDb(fixture());
    const before = snapshot(db);
    const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    const result = await reverseLog(db, logPath!, { log: quiet });
    expect(result.skipped).toEqual([]);
    expect(snapshot(db)).toBe(before);
  });

  it('--reverse skips and reports a field edited after apply, and restores the rest (pin 16)', async () => {
    const db = fakeDb(fixture());
    const { logPath, plan } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    db.collections.workflownodes.documents[2].formData[0].id = 'edited_later';
    const result = await reverseLog(db, logPath!, { log: quiet });
    expect(result.skipped).toEqual([{ collection: 'workflownodes', documentId: 'n3', path: 'formData.0.id' }]);
    expect(result.restored).toBe(plan.changes.length - 1);
    expect(db.collections.workflownodes.documents[2].formData[0].id).toBe('edited_later');
    expect(db.collections.parametersets.documents[1].parameters[0].id).toBe('ladder');
  });

  it('--reverse --dry writes nothing; a log from another database is refused', async () => {
    const db = fakeDb(fixture());
    const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    const after = snapshot(db);
    await reverseLog(db, logPath!, { dryRun: true, log: quiet });
    expect(snapshot(db)).toBe(after);
    await expect(reverseLog(fakeDb(fixture(), 'other-db'), logPath!, { log: quiet })).rejects.toThrow(/database "damplab-test", not "other-db"/);
  });

  it('formatReport names overrides, counts and anything left alone', () => {
    const plan: any = {
      renames: [],
      overrides: [{ serviceName: 'Custom', oldId: 'ladder', newId: 'moclo_ladder' }],
      operations: [],
      counts: { nodes: 0, versionNodes: 0, conditions: 0, screeningRuns: 0 },
      jobIds: [],
      screeningRunsNotRestamped: ['r3'],
      legacyNodes: ['workflownodes n9'],
      changes: []
    };
    const lines = formatReport(plan);
    expect(lines).toContain('  "Custom": ladder → moclo_ladder');
    expect(lines.some((l) => l.includes('r3'))).toBe(true);
    expect(lines.some((l) => l.includes('workflownodes n9'))).toBe(true);
  });
});
