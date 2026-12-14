import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyNeedsLogDir, applyPlan, formatReport, loadMigrationData, parseMigrationFlags, reverseLog, runMigration } from './migrate-parameter-id-uniqueness';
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
    return Object.entries(filter).every(([path, want]) => {
      if (path === '_id') return String(doc._id) === String(want);
      if (want && typeof want === 'object' && '$exists' in want) return (getAt(doc, path) !== undefined) === (want as any).$exists;
      return JSON.stringify(getAt(doc, path)) === JSON.stringify(want);
    });
  }
  /** Implements `$set` only. Anything else (another operator, or a pipeline update) throws, so a test cannot pass by the fake ignoring it. */
  async updateOne(filter: Record<string, unknown>, update: { $set?: Record<string, unknown> }): Promise<{ matchedCount: number }> {
    if (Array.isArray(update)) throw new Error('FakeCollection.updateOne does not implement pipeline updates; cover this path in the integration spec');
    const unsupported = Object.keys(update).filter((op) => op !== '$set');
    if (unsupported.length > 0) throw new Error(`FakeCollection.updateOne does not implement ${unsupported.join(', ')}`);
    const doc = this.documents.find((d) => this.matches(d, filter));
    if (!doc) return { matchedCount: 0 };
    for (const [path, value] of Object.entries(update.$set ?? {})) setAt(doc, path, value);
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
    expect(parseMigrationFlags(['--log-dir', '/logs'])).toEqual({ dryRun: false, logDir: '/logs' });
    expect(parseMigrationFlags(['--dry', '--log-dir', '/logs'])).toEqual({ dryRun: true, logDir: '/logs' });
    expect(parseMigrationFlags(['--log-dir', '/logs', '--reverse', 'x.ndjson'])).toEqual({ dryRun: false, logDir: '/logs', reverse: 'x.ndjson' });
    expect(() => parseMigrationFlags(['--log-dir'])).toThrow(/needs a directory/);
    expect(() => parseMigrationFlags(['--log-dir', '--dry'])).toThrow(/needs a directory/);
    expect(() => parseMigrationFlags(['--verify'])).toThrow(/Unknown flag/);
  });
});

describe('applyNeedsLogDir', () => {
  it('refuses an apply with no --log-dir, and only an apply', () => {
    expect(applyNeedsLogDir({ dryRun: false })).toBe(
      'Apply needs --log-dir <dir>: the change log is what --reverse reads, so put it in a folder that outlives this run (in a container, a mounted host folder). Nothing was written.'
    );
    expect(applyNeedsLogDir({ dryRun: false, logDir: '/logs' })).toBeNull();
    expect(applyNeedsLogDir({ dryRun: true })).toBeNull();
    expect(applyNeedsLogDir({ dryRun: false, reverse: 'x.ndjson' })).toBeNull();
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
    const kinds = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).kind);
    expect(kinds).toEqual(['header', 'change', 'change', 'skipped']);
  });

  it('writes the change log into the given directory and echoes every log line to stdout under CHANGELOG (F18)', async () => {
    const db = fakeDb(fixture());
    const dir = mkdtempSync(join(tmpdir(), 'pidu-'));
    const lines: string[] = [];
    const { logPath } = await runMigration(db, { dryRun: false, logDir: dir, log: (l) => lines.push(l) });
    expect(logPath!.startsWith(dir)).toBe(true);
    expect(readdirSync(dir)).toEqual([logPath!.slice(dir.length + 1)]);
    const fileLines = readFileSync(logPath!, 'utf8').trim().split('\n');
    expect(lines.filter((l) => l.startsWith('CHANGELOG '))).toEqual(fileLines.map((l) => `CHANGELOG ${l}`));
    expect(lines.some((l) => l.includes('Copy it off this machine'))).toBe(false);
  });

  it('stops at the first skipped document and writes nothing after it (F15)', async () => {
    const db = fakeDb(fixture());
    const plan = planParameterIdUniqueness(await loadMigrationData(db));
    db.collections.workflownodes.documents[2].formData[0].id = 'edited';
    const result = await applyPlan(db, plan, join(mkdtempSync(join(tmpdir(), 'pidu-')), 'log.ndjson'));
    expect(result.applied).toEqual([]);
    expect(db.collections.parametersets.documents[1].parameters[0].id).toBe('ladder');
    expect(db.collections.parametersets.documents[1].parameters[1].showIf.parameterId).toBe('ladder');
  });

  it('runMigration says what was skipped, that the run stopped, and to reverse (F15)', async () => {
    const db = fakeDb(fixture());
    const lines: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'pidu-'));
    // runMigration reads and writes in one call, so the edit lands between its read and its write.
    const original = db.collections.workflownodes.updateOne.bind(db.collections.workflownodes);
    db.collections.workflownodes.updateOne = async (f: any, u: any): Promise<{ matchedCount: number }> => {
      db.collections.workflownodes.documents[2].formData[0].id = 'edited';
      return original(f, u);
    };
    const { result } = await runMigration(db, { dryRun: false, logDir: dir, log: (l) => lines.push(l) });
    expect(result!.skipped).toHaveLength(1);
    expect(lines).toContain('  skipped workflownodes n3: changed since it was read');
    expect(lines).toContain('The run stopped at the first skipped document; nothing after it was written.');
    expect(lines).toContain('Run --reverse with this log, then run the migration again.');
  });

  it('writes nothing, not even a log, while a set lists an id twice, and the dry run names it (F4)', async () => {
    const data = fixture();
    data.parametersets[1].parameters.push({ id: 'ladder', name: 'Ladder again', type: 'string' });
    const db = fakeDb(data);
    const before = snapshot(db);
    const dir = mkdtempSync(join(tmpdir(), 'pidu-'));
    const lines: string[] = [];
    const { refused, logPath } = await runMigration(db, { dryRun: false, logDir: dir, log: (l) => lines.push(l) });
    expect(refused).toBe(true);
    expect(logPath).toBeUndefined();
    expect(snapshot(db)).toBe(before);
    expect(readdirSync(dir)).toEqual([]);
    expect(lines).toContain('  "MoClo" lists "ladder" twice');
    expect(lines.some((l) => l.includes('Delete the duplicate parameter in the set editor'))).toBe(true);
    const dry: string[] = [];
    await runMigration(db, { dryRun: true, logDir: dir, log: (l) => dry.push(l) });
    expect(dry).toContain('  "MoClo" lists "ladder" twice');
  });

  it('writes nothing while a job version node holds an moved id as an object (F11)', async () => {
    const data = fixture();
    data.job_versions = [{ _id: 'v1', jobId: 'job2', workflows: [{ nodes: [{ id: 'rf3', serviceId: 'op2', formData: { ladder: 'x' } }] }] }];
    const db = fakeDb(data);
    const before = snapshot(db);
    const lines: string[] = [];
    const { refused } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: (l) => lines.push(l) });
    expect(refused).toBe(true);
    expect(snapshot(db)).toBe(before);
    expect(lines).toContain('  job_versions v1 workflows.0.nodes.0');
  });

  it('--reverse ignores everything logged for a document the apply marked skipped, and restores the rest (F5)', async () => {
    const db = fakeDb(fixture());
    const plan = planParameterIdUniqueness(await loadMigrationData(db));
    db.collections.workflownodes.documents[2].formData[0].id = 'edited';
    const logPath = join(mkdtempSync(join(tmpdir(), 'pidu-')), 'log.ndjson');
    await applyPlan(db, plan, logPath);
    const result = await reverseLog(db, logPath, { log: quiet });
    expect(result).toMatchObject({ restored: 0, skipped: [] });
    expect(db.collections.workflownodes.documents[2].formData[0].id).toBe('edited');
  });

  it('--reverse reports a line left in the log by a crash before its write as skipped (F5)', async () => {
    const db = fakeDb(fixture());
    const plan = planParameterIdUniqueness(await loadMigrationData(db));
    const logPath = join(mkdtempSync(join(tmpdir(), 'pidu-')), 'log.ndjson');
    await applyPlan(db, plan, logPath);
    appendFileSync(logPath, `${JSON.stringify({ kind: 'change', collection: 'workflownodes', documentId: 'n1', path: 'formData.0.id', oldValue: 'ladder', newValue: 'never_written' })}\n`);
    const result = await reverseLog(db, logPath, { log: quiet });
    expect(result.skipped).toEqual([{ collection: 'workflownodes', documentId: 'n1', path: 'formData.0.id' }]);
    expect(result.restored).toBe(plan.changes.length);
  });

  it('--reverse ignores a truncated last line and restores the rest; a bad line elsewhere throws (F5)', async () => {
    const db = fakeDb(fixture());
    const before = snapshot(db);
    const { logPath } = await runMigration(db, { dryRun: false, logDir: mkdtempSync(join(tmpdir(), 'pidu-')), log: quiet });
    const complete = readFileSync(logPath!, 'utf8');
    appendFileSync(logPath!, '{"kind":"change","collection":"workflownod');
    const lines: string[] = [];
    const result = await reverseLog(db, logPath!, { log: (l) => lines.push(l) });
    expect(result.truncatedLastLine).toBe(true);
    expect(lines).toContain('Ignored a truncated last line of the log.');
    expect(snapshot(db)).toBe(before);
    const broken = complete.split('\n');
    broken[1] = '{"kind":"change"';
    writeFileSync(logPath!, broken.join('\n'));
    await expect(reverseLog(db, logPath!, { log: quiet })).rejects.toThrow();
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
      screeningRunsNoFingerprint: ['r4'],
      legacyVersionNodes: ['job_versions v9 workflows.0.nodes.0'],
      duplicateIdsInSets: [],
      fieldRenames: [],
      changes: []
    };
    const lines = formatReport(plan);
    expect(lines).toContain('  "Custom": ladder → moclo_ladder');
    expect(lines.some((l) => l.includes('r3'))).toBe(true);
    expect(lines).toContain('Screening runs with no fingerprint, left as they are: r4');
    expect(lines).toContain('  job_versions v9 workflows.0.nodes.0');
  });
});
