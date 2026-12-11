/**
 * One-off, hand-run after deploy (parameter-id-uniqueness): every parameter id
 * held by two or more Parameter Sets is renamed in all but one of them, with
 * every answer, "Other" text, snapshot, condition and screening fingerprint
 * that names it.
 *
 *   npm run build
 *   npm run migrate:parameter-id-uniqueness -- --dry                       # report only; writes nothing
 *   npm run migrate:parameter-id-uniqueness                                # apply; writes a change log here
 *   npm run migrate:parameter-id-uniqueness -- --reverse <log> [--dry]     # undo an apply from its log
 *
 * Only id strings are written, each guarded on still holding its old value.
 * If anything is skipped or the run stops part-way, run --reverse with its
 * log, then apply again. Idempotent: once no id is shared it finds nothing.
 * Nothing runs this automatically.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { parseScriptFlags } from '../script-flags';
import { FieldChange, MigrationData, MigrationPlan, planParameterIdUniqueness } from './parameter-id-uniqueness.plan';

const { EJSON } = mongoose.mongo.BSON;
const line = (value: unknown): string => `${EJSON.stringify(value as any, { relaxed: false })}\n`;

export interface ApplyResult {
  applied: FieldChange[];
  skipped: Array<{ collection: string; documentId: string; reason: string }>;
}

/** `--reverse <log>` is this script's own; everything else goes through parseScriptFlags (only --dry). */
export function parseMigrationFlags(args: readonly string[]): { dryRun: boolean; reverse?: string } {
  const at = args.indexOf('--reverse');
  if (at === -1) return parseScriptFlags(args);
  const path = args[at + 1];
  if (!path || path.startsWith('--')) throw new Error('--reverse needs the path of a change log.');
  return { ...parseScriptFlags([...args.slice(0, at), ...args.slice(at + 2)]), reverse: path };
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
  if (plan.legacyNodes.length > 0) lines.push(`Nodes with legacy object-shaped answers, not rewritten (fix by hand): ${plan.legacyNodes.join(', ')}`);
  lines.push(`Field changes: ${plan.changes.length}`);
  return lines;
}

/** One guarded update per document, in plan order; each applied change is appended to the log as it lands. */
export async function applyPlan(db: mongoose.mongo.Db, plan: MigrationPlan, logPath: string): Promise<ApplyResult> {
  writeFileSync(logPath, line({ kind: 'header', database: db.databaseName, startedAt: new Date().toISOString(), renames: plan.renames }));
  const groups = new Map<string, { collection: string; documentId: unknown; changes: FieldChange[] }>();
  for (const change of plan.changes) {
    const key = `${change.collection}\u0000${String(change.documentId)}`;
    if (!groups.has(key)) groups.set(key, { collection: change.collection, documentId: change.documentId, changes: [] });
    groups.get(key)!.changes.push(change);
  }
  const result: ApplyResult = { applied: [], skipped: [] };
  for (const group of groups.values()) {
    const filter = { _id: group.documentId, ...Object.fromEntries(group.changes.map((c) => [c.path, c.oldValue])) };
    const update = { $set: Object.fromEntries(group.changes.map((c) => [c.path, c.newValue])) };
    const written = await db.collection(group.collection).updateOne(filter as any, update);
    if (written.matchedCount === 0) {
      result.skipped.push({ collection: group.collection, documentId: String(group.documentId), reason: 'changed since it was read' });
      continue;
    }
    for (const change of group.changes) appendFileSync(logPath, line({ kind: 'change', ...change }));
    result.applied.push(...group.changes);
  }
  return result;
}

/** Restores each logged field still holding its logged new value, newest first; any other field is skipped and listed. */
export async function reverseLog(
  db: mongoose.mongo.Db,
  logPath: string,
  opts: { dryRun?: boolean; log?: (line: string) => void } = {}
): Promise<{ restored: number; skipped: Array<{ collection: string; documentId: string; path: string }> }> {
  const log = opts.log ?? console.log;
  const entries = readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => EJSON.parse(l, { relaxed: false }) as any);
  const header = entries.find((e) => e.kind === 'header');
  if (!header || header.database !== db.databaseName) throw new Error(`This log is from database "${header?.database}", not "${db.databaseName}".`);
  let restored = 0;
  const skipped: Array<{ collection: string; documentId: string; path: string }> = [];
  for (const change of entries.filter((e) => e.kind === 'change').reverse()) {
    const filter = { _id: change.documentId, [change.path]: change.newValue };
    const matched = opts.dryRun
      ? (await db.collection(change.collection).countDocuments(filter as any)) > 0
      : (await db.collection(change.collection).updateOne(filter as any, { $set: { [change.path]: change.oldValue } })).matchedCount > 0;
    if (matched) restored += 1;
    else skipped.push({ collection: change.collection, documentId: String(change.documentId), path: change.path });
  }
  log(`${opts.dryRun ? 'Would restore' : 'Restored'} ${restored} fields; skipped ${skipped.length} edited since the migration:`);
  for (const s of skipped) log(`  ${s.collection} ${s.documentId} ${s.path}`);
  return { restored, skipped };
}

export async function runMigration(
  db: mongoose.mongo.Db,
  opts: { dryRun: boolean; logDir: string; log?: (line: string) => void }
): Promise<{ plan: MigrationPlan; logPath?: string; result?: ApplyResult }> {
  const log = opts.log ?? console.log;
  const plan = planParameterIdUniqueness(await loadMigrationData(db));
  for (const l of formatReport(plan)) log(l);
  if (opts.dryRun) {
    log('Dry run: nothing was written.');
    return { plan };
  }
  if (plan.changes.length === 0) {
    log('Nothing to change.');
    return { plan };
  }
  const logPath = join(opts.logDir, `parameter-id-uniqueness-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`);
  log(`Change log: ${logPath}. Copy it off this machine: --reverse needs it.`);
  const result = await applyPlan(db, plan, logPath);
  log(`Applied ${result.applied.length} field changes; skipped ${result.skipped.length} documents.`);
  for (const s of result.skipped) log(`  skipped ${s.collection} ${s.documentId}: ${s.reason}`);
  if (result.skipped.length > 0) log('Something was skipped: run --reverse with this log, then run the migration again.');
  return { plan, logPath, result };
}

async function main(): Promise<void> {
  const { dryRun, reverse } = parseMigrationFlags(process.argv.slice(2));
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
      const { result } = await runMigration(db, { dryRun, logDir: process.cwd() });
      if (result && result.skipped.length > 0) process.exitCode = 1;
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
