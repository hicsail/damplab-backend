/**
 * One-off, hand-run after deploy (parameter-id-uniqueness): every parameter id
 * held by two or more Parameter Sets is renamed in all but one of them, with
 * every answer, "Other" text, snapshot, condition and screening fingerprint
 * that names it.
 *
 *   npm run build
 *   npm run migrate:parameter-id-uniqueness -- --dry                       # report only; writes nothing
 *   npm run migrate:parameter-id-uniqueness -- --log-dir <dir>             # apply; writes a change log to <dir> (required)
 *   npm run migrate:parameter-id-uniqueness -- --reverse <log> [--dry]     # undo an apply from its log
 *
 * The change log is what --reverse reads, so it must outlive the run. The prod
 * procedure runs this in a throwaway container (docker run --rm), where the
 * working directory is deleted on exit. Bind-mount a host directory and point
 * the log at it, then mount the same directory for --reverse:
 *
 *   docker run --rm -v /home/ubuntu/parameter-id-logs:/logs … node dist/parameter-sets/migrate-parameter-id-uniqueness.js --log-dir /logs
 *   docker run --rm -v /home/ubuntu/parameter-id-logs:/logs … node dist/parameter-sets/migrate-parameter-id-uniqueness.js --reverse /logs/<file>
 *
 * Every log line is also echoed to stdout with a CHANGELOG prefix. That is a copy
 * in the command output, complete only when the command's output is kept in full
 * (SSM's own output keeps the first 24,000 characters unless it goes to S3 or
 * CloudWatch), so the file in --log-dir is the one to keep.
 *
 * Only id strings are written (an object-shaped answer's keys are renamed by a
 * server-side pipeline that keeps their order and types), each write guarded on
 * the document still holding its old values.
 * The log is write-ahead: a document's lines are appended before its write.
 * The run stops at the first document that changed since it was read; then run
 * --reverse with the log and apply again. Idempotent: once no id is shared it
 * finds nothing. Nothing runs this automatically.
 *
 * Deploy order: the UI ships with or before this backend. The old UI mints a
 * bare id from a new set parameter's name, which the new server refuses.
 * Run the migration in a quiet window: no catalog edits and no job saves while
 * it runs, because nodes move before their set is renamed.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { parseScriptFlags } from '../script-flags';
import { FieldChange, FieldRename, MigrationData, MigrationPlan, planParameterIdUniqueness } from './parameter-id-uniqueness.plan';

const { EJSON } = mongoose.mongo.BSON;
const line = (value: unknown): string => `${EJSON.stringify(value as any, { relaxed: false })}\n`;

export interface ApplyResult {
  applied: FieldChange[];
  renamed: FieldRename[];
  skipped: Array<{ collection: string; documentId: string; reason: string }>;
}

/** `--reverse <log>` and `--log-dir <dir>` are this script's own; everything else goes through parseScriptFlags (only --dry). */
export function parseMigrationFlags(args: readonly string[]): { dryRun: boolean; reverse?: string; logDir?: string } {
  const own: { reverse?: string; logDir?: string } = {};
  let rest = [...args];
  const take = (flag: string, key: 'reverse' | 'logDir', what: string): void => {
    const at = rest.indexOf(flag);
    if (at === -1) return;
    const value = rest[at + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} needs ${what}.`);
    own[key] = value;
    rest = [...rest.slice(0, at), ...rest.slice(at + 2)];
  };
  take('--reverse', 'reverse', 'the path of a change log');
  take('--log-dir', 'logDir', 'a directory to write the change log in');
  return { ...parseScriptFlags(rest), ...own };
}

/** An apply must name where its change log goes, because the log is what --reverse reads. Returns the refusal message, or null when the flags are fine. */
export function applyNeedsLogDir(flags: { dryRun: boolean; reverse?: string; logDir?: string }): string | null {
  if (flags.dryRun || flags.reverse || flags.logDir) return null;
  return 'Apply needs --log-dir <dir>: the change log is what --reverse reads, so put it in a folder that outlives this run (in a container, a mounted host folder). Nothing was written.';
}

const OLD_KEY_PREFIX = 'formData.';
const SNAPSHOT_ID = /^parameterSnapshot\.(\d+)\.id$/;

function formDataKey(path: string): string {
  if (!path.startsWith(OLD_KEY_PREFIX)) throw new Error(`Cannot rename a key outside formData: ${path}`);
  return path.slice(OLD_KEY_PREFIX.length);
}

/** Guard for an object-shaped key move: `from` is present and `to` is absent. A dotted query path would read an id containing "." as nested, so both keys are read with `$getField` and a `$literal` name (Mongo 5.0+). */
function keyMoveGuard(from: string, to: string): Record<string, unknown> {
  const missing = (path: string, isMissing: boolean): Record<string, unknown> => ({
    [isMissing ? '$eq' : '$ne']: [{ $type: { $getField: { field: { $literal: formDataKey(path) }, input: '$formData' } } }, 'missing']
  });
  return { $expr: { $and: [missing(from, false), missing(to, true)] } };
}

/**
 * A pipeline update that renames object keys under `formData` in place. Mongo's `$rename` appends the key
 * to the end of the object; this keeps every key where it was and never reads a value into JS, so BSON
 * types stay intact. A classic `$set` cannot be mixed with a pipeline, so the id of each moved
 * `parameterSnapshot` entry is replaced here too, with `$mergeObjects`, which keeps the entry's field order.
 */
function keyRenamePipeline(renames: ReadonlyArray<{ from: string; to: string }>, snapshotIds: ReadonlyArray<{ path: string; value: unknown }>): Record<string, unknown>[] {
  const key = formDataKey;
  const set: Record<string, unknown> = {
    formData: {
      $arrayToObject: {
        $map: {
          input: { $objectToArray: '$formData' },
          in: { k: { $switch: { branches: renames.map((r) => ({ case: { $eq: ['$$this.k', { $literal: key(r.from) }] }, then: { $literal: key(r.to) } })), default: '$$this.k' } }, v: '$$this.v' }
        }
      }
    }
  };
  if (snapshotIds.length > 0) {
    const branches = snapshotIds.map(({ path, value }) => {
      const index = SNAPSHOT_ID.exec(path);
      if (!index) throw new Error(`Cannot write ${path} in the same update as a key rename.`);
      return { case: { $eq: ['$$i', Number(index[1])] }, then: { $mergeObjects: ['$$entry', { id: { $literal: value } }] } };
    });
    set.parameterSnapshot = {
      $map: {
        input: { $range: [0, { $size: '$parameterSnapshot' }] },
        as: 'i',
        in: { $let: { vars: { entry: { $arrayElemAt: ['$parameterSnapshot', '$$i'] } }, in: { $switch: { branches, default: '$$entry' } } } }
      }
    };
  }
  return [{ $set: set }];
}

export async function loadMigrationData(db: mongoose.mongo.Db): Promise<MigrationData> {
  const all = (name: string): Promise<any[]> => db.collection(name).find({}).toArray();
  return {
    parameterSets: await all('parametersets'),
    services: await all('damplabservices'),
    nodes: await all('workflownodes'),
    versions: await all('job_versions'),
    workflows: await all('workflows'),
    jobs: await all('jobs'),
    screeningRuns: await all('screening_runs')
  };
}

export function formatReport(plan: MigrationPlan): string[] {
  const lines = [`Parameter ids to rename: ${plan.renames.length}`];
  for (const r of plan.renames) lines.push(`  "${r.oldId}" in "${r.setName}" → ${r.newId} (keeper "${r.keeperSetName}": ${r.reason})`);
  if (plan.overrides.length > 0) {
    lines.push(`Operation parameters overriding a renamed one, renamed with it: ${plan.overrides.length}`);
    for (const o of plan.overrides) lines.push(`  "${o.serviceName}": ${o.oldId} → ${o.newId}`);
  }
  lines.push(`Operations affected: ${plan.operations.length}${plan.operations.length ? ` — ${plan.operations.map((o) => `"${o.name}"`).join(', ')}` : ''}`);
  lines.push(`Workflow nodes: ${plan.counts.nodes} · job version nodes: ${plan.counts.versionNodes} · conditions: ${plan.counts.conditions} · screening runs restamped: ${plan.counts.screeningRuns}`);
  lines.push(`Jobs: ${plan.jobIds.length ? plan.jobIds.join(', ') : 'none'}`);
  if (plan.screeningRunsNotRestamped.length > 0) {
    lines.push(`Screening runs left as they are (their fingerprint did not reproduce, so they already read out of date): ${plan.screeningRunsNotRestamped.join(', ')}`);
  }
  if (plan.screeningRunsNoFingerprint.length > 0) lines.push(`Screening runs with no fingerprint, left as they are: ${plan.screeningRunsNoFingerprint.join(', ')}`);
  lines.push(...blockers(plan));
  lines.push(`Field changes: ${plan.changes.length}${plan.fieldRenames.length ? ` · answer keys moved: ${plan.fieldRenames.length}` : ''}`);
  return lines;
}

/** What stops an apply from writing anything. Empty when the plan can be applied. */
export function blockers(plan: MigrationPlan): string[] {
  const lines: string[] = [];
  if (plan.duplicateIdsInSets.length > 0) {
    lines.push('A set lists the same parameter id twice, so renaming one copy would leave the id shared. Delete the duplicate parameter in the set editor, then run again:');
    for (const d of plan.duplicateIdsInSets) lines.push(`  "${d.setName}" lists "${d.id}" twice`);
  }
  if (plan.legacyVersionNodes.length > 0) {
    lines.push('Job version nodes store their answers as an object, which cannot be moved safely, so nothing is written until they are dealt with:');
    for (const l of plan.legacyVersionNodes) lines.push(`  ${l}`);
  }
  return lines;
}

/** One guarded update per document, in plan order. A document's log lines are appended before its write; the first write that matches nothing is logged as skipped and stops the run. */
export async function applyPlan(db: mongoose.mongo.Db, plan: MigrationPlan, logPath: string, opts: { echo?: (line: string) => void } = {}): Promise<ApplyResult> {
  // Every line goes to the file and, as a backup copy, to `echo` (stdout in the real run).
  const record = (entry: unknown, first = false): void => {
    const text = line(entry);
    if (first) writeFileSync(logPath, text);
    else appendFileSync(logPath, text);
    opts.echo?.(text.trimEnd());
  };
  record({ kind: 'header', database: db.databaseName, startedAt: new Date().toISOString(), renames: plan.renames }, true);
  type Group = { collection: string; documentId: unknown; changes: FieldChange[]; renames: FieldRename[] };
  const groups = new Map<string, Group>();
  const groupOf = (collection: string, documentId: unknown): Group => {
    const key = `${collection}\u0000${String(documentId)}`;
    if (!groups.has(key)) groups.set(key, { collection, documentId, changes: [], renames: [] });
    return groups.get(key)!;
  };
  // Key renames are all in workflownodes, which is written first, so they sort ahead of the later collections.
  for (const rename of plan.fieldRenames) groupOf(rename.collection, rename.documentId).renames.push(rename);
  for (const change of plan.changes) groupOf(change.collection, change.documentId).changes.push(change);
  const result: ApplyResult = { applied: [], renamed: [], skipped: [] };
  for (const group of groups.values()) {
    for (const rename of group.renames) record({ kind: 'rename', ...rename });
    for (const change of group.changes) record({ kind: 'change', ...change });
    const filter: Record<string, unknown> = { _id: group.documentId };
    for (const c of group.changes) filter[c.path] = c.oldValue;
    if (group.renames.length > 0) filter.$and = group.renames.map((r) => keyMoveGuard(r.from, r.to));
    // An object-shaped answer's keys move by pipeline (order and types kept); an array-shaped document takes concrete-path `$set`s.
    const update =
      group.renames.length > 0
        ? keyRenamePipeline(
            group.renames,
            group.changes.map((c) => ({ path: c.path, value: c.newValue }))
          )
        : { $set: Object.fromEntries(group.changes.map((c) => [c.path, c.newValue])) };
    const written = await db.collection(group.collection).updateOne(filter as any, update as any);
    if (written.matchedCount === 0) {
      record({ kind: 'skipped', collection: group.collection, documentId: group.documentId });
      result.skipped.push({ collection: group.collection, documentId: String(group.documentId), reason: 'changed since it was read' });
      break;
    }
    result.applied.push(...group.changes);
    result.renamed.push(...group.renames);
  }
  return result;
}

export interface ReverseResult {
  restored: number;
  skipped: Array<{ collection: string; documentId: string; path: string }>;
  /** The last line of the log was cut off and was ignored. */
  truncatedLastLine: boolean;
}

/** Restores each logged field still holding its logged new value, newest first; any other field is skipped and listed. A document the apply marked skipped is left alone. */
export async function reverseLog(db: mongoose.mongo.Db, logPath: string, opts: { dryRun?: boolean; log?: (line: string) => void } = {}): Promise<ReverseResult> {
  const log = opts.log ?? console.log;
  const rawLines = readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '');
  let truncatedLastLine = false;
  const entries: any[] = [];
  rawLines.forEach((raw, i) => {
    try {
      entries.push(EJSON.parse(raw, { relaxed: false }));
    } catch (error) {
      if (i !== rawLines.length - 1) throw error;
      truncatedLastLine = true;
      log('Ignored a truncated last line of the log.');
    }
  });
  const header = entries.find((e) => e.kind === 'header');
  if (!header || header.database !== db.databaseName) throw new Error(`This log is from database "${header?.database}", not "${db.databaseName}".`);
  const docKey = (e: any): string => `${e.collection}\u0000${String(e.documentId)}`;
  const skippedDocs = new Set(entries.filter((e) => e.kind === 'skipped').map(docKey));
  let restored = 0;
  const skipped: ReverseResult['skipped'] = [];
  // Newest first. Each key move goes back by a pipeline that keeps key order, so the order of undoing between keys does not matter.
  const undoOrder = entries.filter((e) => (e.kind === 'change' || e.kind === 'rename') && !skippedDocs.has(docKey(e))).reverse();
  for (const entry of undoOrder) {
    const collection = db.collection(entry.collection);
    const isRename = entry.kind === 'rename';
    const filter = isRename ? { _id: entry.documentId, ...keyMoveGuard(entry.to, entry.from) } : { _id: entry.documentId, [entry.path]: entry.newValue };
    const undo = isRename ? keyRenamePipeline([{ from: entry.to, to: entry.from }], []) : { $set: { [entry.path]: entry.oldValue } };
    const matched = opts.dryRun ? (await collection.countDocuments(filter as any)) > 0 : (await collection.updateOne(filter as any, undo as any)).matchedCount > 0;
    if (matched) restored += 1;
    else skipped.push({ collection: entry.collection, documentId: String(entry.documentId), path: isRename ? entry.to : entry.path });
  }
  log(`${opts.dryRun ? 'Would restore' : 'Restored'} ${restored} fields; skipped ${skipped.length} edited since the migration:`);
  for (const s of skipped) log(`  ${s.collection} ${s.documentId} ${s.path}`);
  return { restored, skipped, truncatedLastLine };
}

export async function runMigration(
  db: mongoose.mongo.Db,
  opts: { dryRun: boolean; logDir: string; log?: (line: string) => void }
): Promise<{ plan: MigrationPlan; logPath?: string; result?: ApplyResult; refused?: boolean }> {
  const log = opts.log ?? console.log;
  const plan = planParameterIdUniqueness(await loadMigrationData(db));
  for (const l of formatReport(plan)) log(l);
  if (opts.dryRun) {
    log('Dry run: nothing was written.');
    return { plan };
  }
  if (plan.changes.length === 0 && plan.fieldRenames.length === 0) {
    log('Nothing to change.');
    return { plan };
  }
  if (blockers(plan).length > 0) {
    log('Nothing was written: fix the above, then run again.');
    return { plan, refused: true };
  }
  mkdirSync(opts.logDir, { recursive: true });
  const logPath = join(opts.logDir, `parameter-id-uniqueness-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`);
  log(`Change log: ${logPath}. --reverse needs this file: keep it where it outlives the run (see --log-dir). Each line is also printed below, prefixed CHANGELOG.`);
  const result = await applyPlan(db, plan, logPath, { echo: (l) => log(`CHANGELOG ${l}`) });
  log(`Applied ${result.applied.length} field changes and ${result.renamed.length} key moves; skipped ${result.skipped.length} documents.`);
  for (const s of result.skipped) log(`  skipped ${s.collection} ${s.documentId}: ${s.reason}`);
  if (result.skipped.length > 0) {
    log('The run stopped at the first skipped document; nothing after it was written.');
    log('Run --reverse with this log, then run the migration again.');
  }
  return { plan, logPath, result };
}

async function main(): Promise<void> {
  const flags = parseMigrationFlags(process.argv.slice(2));
  const { dryRun, reverse, logDir } = flags;
  const refusal = applyNeedsLogDir(flags);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Run with: npm run migrate:parameter-id-uniqueness');
    process.exit(1);
  }
  await mongoose.connect(uri);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('No database handle after connect');
    if (reverse) {
      const { skipped } = await reverseLog(db, reverse, { dryRun });
      if (skipped.length > 0) process.exitCode = 1;
    } else {
      const { result, refused } = await runMigration(db, { dryRun, logDir: logDir ?? process.cwd() });
      if (refused || (result && result.skipped.length > 0)) process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
