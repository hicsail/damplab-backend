import { createHash } from 'crypto';
import { Job } from './job.model';
import { isScreenedParameter, screeningStringsFromValue } from './job-screening.util';
import { getMultiValueParamIds, normalizeFormDataToArray } from '../workflow/utils/form-data.util';
import { fileRecord, flattenValues, isTableType, sampleSheetKeyOf } from '../workflow/utils/sample-sheet.util';

export interface ScreeningCustomerDetails {
  name: string;
  company: string;
  email: string | null;
}

export interface FlaggedAnswer {
  nodeId: string;
  paramId: string;
  values: unknown[];
  /** A Table's screening columns: they decide which of the file's columns a screen sends. */
  screeningFields?: string[];
}

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** The customer details a screen sends, read from the job alone: name falls back display name, username, email. */
export function screeningCustomerDetails(job: Pick<Job, 'clientDisplayName' | 'username' | 'email' | 'institute'>): ScreeningCustomerDetails {
  const email = trimmed(job.email);
  return {
    name: trimmed(job.clientDisplayName) || trimmed(job.username) || email,
    company: trimmed(job.institute),
    email: email || null
  };
}

/**
 * What a flagged parameter's stored answer contributes to the fingerprint; an empty array means
 * no value. Text is its trimmed strings. A Table or File Upload is each file's key and filename, never its contents.
 */
export function flaggedAnswerValue(paramType: string, value: unknown): unknown[] {
  if (paramType === 'string') return screeningStringsFromValue(value);
  if (isTableType(paramType) || paramType === 'file') {
    return flattenValues(value)
      .filter((v) => v !== null && v !== undefined && v !== '')
      .map((v) => ({ key: sampleSheetKeyOf(v) ?? null, filename: fileRecord(v)?.filename ?? null }));
  }
  return [];
}

/** One flagged parameter's stored answer as the fingerprint takes it; null when it has no value. */
export function flaggedAnswerOf(nodeId: string, param: { id: string; type: string; screeningFields?: unknown }, value: unknown): FlaggedAnswer | null {
  const values = flaggedAnswerValue(param.type, value);
  if (values.length === 0) return null;
  return { nodeId, paramId: param.id, values, screeningFields: isTableType(param.type) ? normalizeScreeningFields(param.screeningFields) : [] };
}

/** Every flagged answer on one node, from its effective parameters and stored formData: what JobScreeningService reads per node. */
export function nodeFlaggedAnswers(nodeId: string, parameters: unknown[], formData: unknown): FlaggedAnswer[] {
  const entries = normalizeFormDataToArray(formData, getMultiValueParamIds(parameters));
  const out: FlaggedAnswer[] = [];
  for (const param of parameters) {
    if (!isScreenedParameter(param)) continue;
    const answer = flaggedAnswerOf(nodeId, param, entries.find((entry) => entry.id === param.id)?.value);
    if (answer) out.push(answer);
  }
  return out;
}

/** Trimmed, de-duplicated and sorted, so reordering the same columns is not a change. */
export function normalizeScreeningFields(fields: unknown): string[] {
  if (!Array.isArray(fields)) return [];
  return [
    ...new Set(
      fields
        .filter((f): f is string => typeof f === 'string')
        .map((f) => f.trim())
        .filter((f) => f !== '')
    )
  ].sort();
}

/** The fingerprint scheme a new run is stored with: 2 covers the flagged answers only; a run without a version covers answers plus customer details. */
export const SCREENING_FINGERPRINT_VERSION = 2;

export interface ScreeningFingerprints {
  /** Answers plus customer details: what runs from before version 2 stored. */
  legacy: string;
  /** Answers only: what version-2 runs store. */
  answers: string;
}

/** The sorted, normalized answer list both fingerprints hash. */
function canonicalAnswers(answers: FlaggedAnswer[]): Array<{ nodeId: string; paramId: string; values: unknown[]; screeningFields: string[] }> {
  const sorted = [...answers].sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : a.paramId < b.paramId ? -1 : a.paramId > b.paramId ? 1 : 0));
  return sorted.map(({ nodeId, paramId, values, screeningFields }) => ({ nodeId, paramId, values, screeningFields: normalizeScreeningFields(screeningFields) }));
}

const sha256 = (canonical: string): string => createHash('sha256').update(canonical).digest('hex');

/** Legacy (version-less) fingerprint: answers plus customer details. Kept byte-identical so older runs still compare. */
export function computeScreeningFingerprint(answers: FlaggedAnswer[], customer: ScreeningCustomerDetails): string {
  return sha256(JSON.stringify({ answers: canonicalAnswers(answers), customer: { name: customer.name, company: customer.company, email: customer.email } }));
}

/** Version-2 fingerprint: the flagged answers alone, so a customer-detail edit is not a change. */
export function computeAnswersFingerprint(answers: FlaggedAnswer[]): string {
  return sha256(JSON.stringify({ answers: canonicalAnswers(answers) }));
}

/** Whether a stored run still matches the job: a version-2 run against the answers fingerprint, any older run against the legacy one. */
export function runFingerprintMatches(run: { fingerprint?: string | null; fingerprintVersion?: number | null }, current: ScreeningFingerprints): boolean {
  if (!run.fingerprint) return false;
  return run.fingerprint === (run.fingerprintVersion === SCREENING_FINGERPRINT_VERSION ? current.answers : current.legacy);
}
