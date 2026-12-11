/**
 * The parameter-id-uniqueness migration, decided in memory: which sets keep a
 * shared id, what the others are renamed to, and every stored id string that
 * changes with them. Pure: the script (migrate-parameter-id-uniqueness.ts)
 * loads the collections and writes the changes.
 */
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
