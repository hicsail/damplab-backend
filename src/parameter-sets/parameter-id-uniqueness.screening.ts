/**
 * Screening runs across the parameter-id rename: a run's fingerprint hashes each
 * flagged answer's parameter id, so a renamed flagged parameter would turn every
 * screen of it stale. A run is restamped only when its stored fingerprint
 * reproduces, from the data as it was, exactly as the service computes it.
 */
import { effectiveParameters, ParameterSetLike, setsByIdMap } from '../services/effective-parameters';
import {
  computeAnswersFingerprint,
  computeScreeningFingerprint,
  FlaggedAnswer,
  nodeFlaggedAnswers,
  runFingerprintMatches,
  SCREENING_FINGERPRINT_VERSION,
  screeningCustomerDetails,
  ScreeningFingerprints
} from '../job/screening-fingerprint.util';
import type { FieldChange, MigrationData } from './parameter-id-uniqueness.plan';

function fingerprintsOf(job: any, sets: any[], services: any[], nodes: any[], workflows: any[]): ScreeningFingerprints {
  const setsById = setsByIdMap(sets as ParameterSetLike[]);
  const serviceById = new Map(services.map((s) => [String(s._id), s] as const));
  const nodeById = new Map(nodes.map((n) => [String(n._id), n] as const));
  const workflowById = new Map(workflows.map((w) => [String(w._id), w] as const));
  const answers: FlaggedAnswer[] = [];
  for (const workflowId of new Set<string>((job.workflows ?? []).map(String))) {
    for (const nodeRef of workflowById.get(String(workflowId))?.nodes ?? []) {
      const node = nodeById.get(String(nodeRef));
      const service = node?.service ? serviceById.get(String(node.service)) : undefined;
      if (!node || !service) continue;
      answers.push(...nodeFlaggedAnswers(String(node.id), effectiveParameters(service, setsById), node.formData));
    }
  }
  return { legacy: computeScreeningFingerprint(answers, screeningCustomerDetails(job)), answers: computeAnswersFingerprint(answers) };
}

export function screeningRunChanges(
  data: MigrationData,
  after: Pick<MigrationData, 'parameterSets' | 'services' | 'nodes'>,
  jobIds: string[]
): { changes: FieldChange[]; notRestamped: string[]; noFingerprint: string[] } {
  const out: FieldChange[] = [];
  const notRestamped: string[] = [];
  const noFingerprint: string[] = [];
  for (const jobId of jobIds) {
    const job = data.jobs.find((j) => String(j._id) === jobId);
    if (!job) continue;
    const before = fingerprintsOf(job, data.parameterSets, data.services, data.nodes, data.workflows);
    const next = fingerprintsOf(job, after.parameterSets, after.services, after.nodes, data.workflows);
    if (before.answers === next.answers && before.legacy === next.legacy) continue;
    for (const run of data.screeningRuns.filter((r) => String(r.jobId) === jobId)) {
      if (!run.fingerprint) {
        noFingerprint.push(String(run._id));
        continue;
      }
      if (!runFingerprintMatches(run, before)) {
        notRestamped.push(String(run._id));
        continue;
      }
      const newValue = run.fingerprintVersion === SCREENING_FINGERPRINT_VERSION ? next.answers : next.legacy;
      out.push({ collection: 'screening_runs', documentId: run._id, path: 'fingerprint', oldValue: run.fingerprint, newValue });
    }
  }
  return { changes: out, notRestamped, noFingerprint };
}
