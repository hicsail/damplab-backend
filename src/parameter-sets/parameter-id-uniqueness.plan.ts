/**
 * The parameter-id-uniqueness migration, decided in memory: which sets keep a
 * shared id, what the others are renamed to, and every stored id string that
 * changes with them. Pure: the script (migrate-parameter-id-uniqueness.ts)
 * loads the collections and writes the changes.
 */
import { isOtherTextEntryId, otherTextEntryId, otherTextParentId } from '../workflow/utils/other-option.util';
import { screeningRunChanges } from './parameter-id-uniqueness.screening';
import { firstFreeId, setParameterBaseId } from './parameter-id.util';

/** The raw collections, as `db.collection(name).find({}).toArray()` returns them. */
export interface MigrationData {
  parameterSets: any[];
  /** Every `damplabservices` document, soft-deleted included: their nodes still exist. */
  services: any[];
  nodes: any[];
  versions: any[];
  workflows: any[];
  jobs: any[];
  screeningRuns: any[];
}

/** One stored value the migration changes: always an id string at a concrete path. */
export interface FieldChange {
  collection: string;
  documentId: unknown;
  path: string;
  oldValue: unknown;
  newValue: unknown;
}

export interface ParameterRename {
  setId: string;
  setName: string;
  parameterName: string;
  oldId: string;
  newId: string;
  keeperSetId: string;
  keeperSetName: string;
  /** Why the keeper keeps the bare id: "most answers (12 vs 3)" or "tie at 0 answers; older set". */
  reason: string;
}

/** An operation's own parameter overriding a renamed set parameter: renamed with it (pin 14). */
export interface OverrideRename {
  serviceId: string;
  serviceName: string;
  setId: string;
  oldId: string;
  newId: string;
}

export interface MigrationPlan {
  renames: ParameterRename[];
  overrides: OverrideRename[];
  /** In write order: workflownodes, job_versions, screening_runs, damplabservices, parametersets (a set's own rename last). */
  changes: FieldChange[];
  /** Operations that use a renamed set. */
  operations: Array<{ id: string; name: string }>;
  counts: { nodes: number; versionNodes: number; conditions: number; screeningRuns: number };
  jobIds: string[];
  /** Screening runs of affected jobs whose fingerprint did not reproduce from the data as it was: already out of date, left as they are. */
  screeningRunsNotRestamped: string[];
  /** Nodes whose formData is the legacy object shape: listed, not rewritten. */
  legacyNodes: string[];
}

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The parameter ids a set or an operation stores. */
export const idsOf = (doc: unknown): string[] =>
  (isRecord(doc) && Array.isArray(doc.parameters) ? doc.parameters : []).filter((p: unknown) => isRecord(p) && typeof p.id === 'string').map((p: any) => p.id as string);

/** The answer ids in a node's formData, in either stored shape. */
export const formDataIds = (formData: unknown): string[] =>
  Array.isArray(formData) ? formData.filter((e) => isRecord(e) && typeof e.id === 'string').map((e: any) => e.id as string) : isRecord(formData) ? Object.keys(formData) : [];

export const setIdsOf = (service: any): string[] => (Array.isArray(service?.parameterSetIds) ? service.parameterSetIds : []).map((id: unknown) => String(id));

const byIdString = (a: any, b: any): number => (String(a._id) < String(b._id) ? -1 : String(a._id) > String(b._id) ? 1 : 0);

/**
 * Every parameter id held by two or more sets, and what each holder but one is
 * renamed to. The keeper has the most saved answers under the id (nodes of the
 * operations that use it); a tie goes to the older set. New ids follow rule 1,
 * past every set's ids, the own ids of the operations using the set, and the
 * answer ids already on their nodes.
 */
export function planRenames(data: MigrationData): ParameterRename[] {
  const sets = [...data.parameterSets].sort(byIdString);
  const holders = new Map<string, any[]>();
  for (const set of sets) for (const id of new Set(idsOf(set))) holders.set(id, [...(holders.get(id) ?? []), set]);

  const nodesByService = new Map<string, any[]>();
  for (const node of data.nodes) nodesByService.set(String(node.service), [...(nodesByService.get(String(node.service)) ?? []), node]);
  const usersOf = (set: any): any[] => data.services.filter((service) => setIdsOf(service).includes(String(set._id)));
  const nodesOf = (services: any[]): any[] => services.flatMap((service) => nodesByService.get(String(service._id)) ?? []);
  const answersFor = (set: any, id: string): number => nodesOf(usersOf(set)).filter((n) => formDataIds(n.formData).includes(id)).length;

  const taken = new Set(sets.flatMap(idsOf));
  const renames: ParameterRename[] = [];
  for (const [id, holding] of [...holders].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (holding.length < 2) continue;
    const counted = holding.map((set) => ({ set, answers: answersFor(set, id) }));
    // Oldest first, so a strict ">" leaves a tie with the older set.
    const keeper = counted.reduce((best, c) => (c.answers > best.answers ? c : best));
    for (const { set, answers } of counted) {
      if (set === keeper.set) continue;
      const parameter = set.parameters.find((p: any) => p?.id === id);
      const name = typeof parameter?.name === 'string' && parameter.name.trim() !== '' ? parameter.name : id;
      const users = usersOf(set);
      const reserved = new Set([...taken, ...users.flatMap(idsOf), ...nodesOf(users).flatMap((n) => formDataIds(n.formData))]);
      const newId = firstFreeId(setParameterBaseId(set.name, name), reserved);
      taken.add(newId);
      renames.push({
        setId: String(set._id),
        setName: set.name,
        parameterName: name,
        oldId: id,
        newId,
        keeperSetId: String(keeper.set._id),
        keeperSetName: keeper.set.name,
        reason: keeper.answers > answers ? `most answers (${keeper.answers} vs ${answers})` : `tie at ${answers} answers; older set`
      });
    }
  }
  return renames;
}

/** `doc` with `value` at the dotted `path`; every container on the path is copied, nothing is mutated. */
export function withValueAt(doc: any, path: string, value: unknown): any {
  const [head, ...rest] = path.split('.');
  const copy: any = Array.isArray(doc) ? [...doc] : { ...doc };
  copy[head] = rest.length === 0 ? value : withValueAt(doc?.[head], rest.join('.'), value);
  return copy;
}

/** The documents as they will be once `collection`'s changes are written. */
export function withChanges(docs: any[], collection: string, changes: FieldChange[]): any[] {
  const mine = changes.filter((c) => c.collection === collection);
  return docs.map((doc) => mine.filter((c) => String(c.documentId) === String(doc._id)).reduce((d, c) => withValueAt(d, c.path, c.newValue), doc));
}

/** Every comparison in a condition tree, with the path of the object that holds it. */
function comparisonsAt(condition: unknown, path: string, out: Array<{ comparison: any; path: string }> = []): Array<{ comparison: any; path: string }> {
  if (isRecord(condition) && Array.isArray(condition.all)) condition.all.forEach((c: unknown, i: number) => comparisonsAt(c, `${path}.all.${i}`, out));
  else if (isRecord(condition) && Array.isArray(condition.any)) condition.any.forEach((c: unknown, i: number) => comparisonsAt(c, `${path}.any.${i}`, out));
  else if (isRecord(condition) && typeof condition.parameterId === 'string') out.push({ comparison: condition, path });
  return out;
}

const qualifierOf = (comparison: any): string | undefined => (typeof comparison.parameterSetId === 'string' && comparison.parameterSetId !== '' ? comparison.parameterSetId : undefined);

/** The id an answer, "Other" text or snapshot entry moves to, if it moves. */
function movedId(id: unknown, moves: ReadonlyMap<string, string>): string | undefined {
  if (typeof id !== 'string') return undefined;
  if (moves.has(id)) return moves.get(id);
  if (isOtherTextEntryId(id) && moves.has(otherTextParentId(id))) return otherTextEntryId(moves.get(otherTextParentId(id))!);
  return undefined;
}

export function planParameterIdUniqueness(data: MigrationData): MigrationPlan {
  const renames = planRenames(data);
  const order = ['workflownodes', 'job_versions', 'screening_runs', 'damplabservices', 'parametersets'] as const;
  const changes: Record<typeof order[number], FieldChange[]> = { workflownodes: [], job_versions: [], screening_runs: [], damplabservices: [], parametersets: [] };
  const push = (collection: typeof order[number], documentId: unknown, path: string, oldValue: unknown, newValue: unknown): void => {
    changes[collection].push({ collection, documentId, path, oldValue, newValue });
  };
  const counts = { nodes: 0, versionNodes: 0, conditions: 0, screeningRuns: 0 };
  const renamed = new Map(renames.map((r) => [`${r.setId}\u0000${r.oldId}`, r.newId] as const));
  const renamedIn = (setId: string, id: string): string | undefined => renamed.get(`${setId}\u0000${id}`);
  const setsById = new Map(data.parameterSets.map((s) => [String(s._id), s] as const));
  const renamedSetIds = new Set(renames.map((r) => r.setId));

  // 1. Per operation: which answers move, and which own parameters move with their set.
  const overrides: OverrideRename[] = [];
  const answerMoves = new Map<string, Map<string, string>>();
  const ownMoves = new Map<string, Map<string, string>>();
  const operations: Array<{ id: string; name: string }> = [];
  for (const service of data.services) {
    const serviceId = String(service._id);
    const setIds = setIdsOf(service);
    const own = new Set(idsOf(service));
    const moves = new Map<string, string>();
    const ownMoved = new Map<string, string>();
    for (const r of renames) {
      if (!setIds.includes(r.setId) || moves.has(r.oldId)) continue;
      if (own.has(r.oldId)) {
        moves.set(r.oldId, r.newId);
        ownMoved.set(r.oldId, r.newId);
        overrides.push({ serviceId, serviceName: service.name, setId: r.setId, oldId: r.oldId, newId: r.newId });
      } else if (setIds.find((id) => idsOf(setsById.get(id)).includes(r.oldId)) === r.setId) {
        moves.set(r.oldId, r.newId);
      }
    }
    if (setIds.some((id) => renamedSetIds.has(id))) operations.push({ id: serviceId, name: service.name });
    if (moves.size > 0) answerMoves.set(serviceId, moves);
    if (ownMoved.size > 0) ownMoves.set(serviceId, ownMoved);
  }

  // Which job each live node belongs to.
  const jobOfWorkflow = new Map<string, string>();
  for (const job of data.jobs) for (const wf of job.workflows ?? []) jobOfWorkflow.set(String(wf), String(job._id));
  const jobOfNode = new Map<string, string>();
  for (const wf of data.workflows) for (const n of wf.nodes ?? []) if (jobOfWorkflow.has(String(wf._id))) jobOfNode.set(String(n), jobOfWorkflow.get(String(wf._id))!);
  const jobIds = new Set<string>();
  const legacyNodes: string[] = [];

  /** Rewrites one node's answers and snapshot under `prefix`; returns how many fields changed. */
  const rewriteNode = (collection: 'workflownodes' | 'job_versions', documentId: unknown, prefix: string, n: any, moves: ReadonlyMap<string, string>, label: string): number => {
    let changed = 0;
    if (isRecord(n.formData) && formDataIds(n.formData).some((id) => movedId(id, moves) !== undefined)) legacyNodes.push(label);
    for (const field of ['formData', 'parameterSnapshot'] as const) {
      if (!Array.isArray(n[field])) continue;
      n[field].forEach((entry: any, k: number) => {
        const next = movedId(entry?.id, moves);
        if (next === undefined) return;
        push(collection, documentId, `${prefix}${field}.${k}.id`, entry.id, next);
        changed += 1;
      });
    }
    return changed;
  };

  // 2. Nodes and version nodes.
  for (const n of data.nodes) {
    const moves = answerMoves.get(String(n.service));
    if (!moves) continue;
    if (rewriteNode('workflownodes', n._id, '', n, moves, `workflownodes ${String(n._id)}`) > 0) {
      counts.nodes += 1;
      const job = jobOfNode.get(String(n._id));
      if (job) jobIds.add(job);
    }
  }
  for (const version of data.versions) {
    (version.workflows ?? []).forEach((wf: any, w: number) =>
      (wf?.nodes ?? []).forEach((vn: any, i: number) => {
        const moves = answerMoves.get(String(vn?.serviceId));
        if (!moves) return;
        const prefix = `workflows.${w}.nodes.${i}.`;
        if (rewriteNode('job_versions', version._id, prefix, vn, moves, `job_versions ${String(version._id)} workflows.${w}.nodes.${i}`) > 0) {
          counts.versionNodes += 1;
          jobIds.add(String(version.jobId));
        }
      })
    );
  }

  // 3. Operations' own parameters: overrides and their conditions.
  for (const service of data.services) {
    const moved = ownMoves.get(String(service._id)) ?? new Map<string, string>();
    (Array.isArray(service.parameters) ? service.parameters : []).forEach((p: any, j: number) => {
      if (typeof p?.id === 'string' && moved.has(p.id)) push('damplabservices', service._id, `parameters.${j}.id`, p.id, moved.get(p.id));
      for (const { comparison, path } of comparisonsAt(p?.showIf, `parameters.${j}.showIf`)) {
        const qualifier = qualifierOf(comparison);
        const next = qualifier !== undefined ? renamedIn(qualifier, comparison.parameterId) : moved.get(comparison.parameterId);
        if (next === undefined) continue;
        push('damplabservices', service._id, `${path}.parameterId`, comparison.parameterId, next);
        counts.conditions += 1;
      }
    });
  }

  // 4. Sets, last: conditions, then the renamed parameters themselves.
  for (const set of data.parameterSets) {
    const setId = String(set._id);
    const parameters: any[] = Array.isArray(set.parameters) ? set.parameters : [];
    parameters.forEach((p, j) => {
      for (const { comparison, path } of comparisonsAt(p?.showIf, `parameters.${j}.showIf`)) {
        const next = renamedIn(qualifierOf(comparison) ?? setId, comparison.parameterId);
        if (next === undefined) continue;
        push('parametersets', set._id, `${path}.parameterId`, comparison.parameterId, next);
        counts.conditions += 1;
      }
    });
    parameters.forEach((p, j) => {
      const next = typeof p?.id === 'string' ? renamedIn(setId, p.id) : undefined;
      if (next !== undefined) push('parametersets', set._id, `parameters.${j}.id`, p.id, next);
    });
  }

  const sortedJobs = [...jobIds].sort();
  const written = order.flatMap((collection) => changes[collection]);
  const after = {
    parameterSets: withChanges(data.parameterSets, 'parametersets', written),
    services: withChanges(data.services, 'damplabservices', written),
    nodes: withChanges(data.nodes, 'workflownodes', written)
  };
  const screening = screeningRunChanges(data, after, sortedJobs);
  changes.screening_runs.push(...screening.changes);
  counts.screeningRuns = screening.changes.length;

  return {
    renames,
    overrides,
    changes: order.flatMap((collection) => changes[collection]),
    operations,
    counts,
    jobIds: sortedJobs,
    screeningRunsNotRestamped: screening.notRestamped,
    legacyNodes
  };
}
