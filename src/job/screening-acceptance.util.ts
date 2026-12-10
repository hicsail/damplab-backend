import { HomologyScreeningStatus, JobState } from './job.model';
import { JobKycState } from './kyc-check.model';
import { kycMessage } from './job-kyc.util';
import { runFingerprintMatches, ScreeningFingerprints } from './screening-fingerprint.util';
import { CustomerScreeningStatus, JobAcceptanceScreening, JobAcceptanceScreeningState, ScreeningRun } from './screening-run.model';
import type { ScreeningAcceptanceKyc, ScreeningAcceptanceScreen } from './screening-acceptance.model';

/** The gate's answer and the two reads it was decided on, taken in one pass. Either half is null when nothing was read. */
export interface AcceptanceSnapshot {
  gate: JobAcceptanceScreening;
  screen: ScreeningAcceptanceScreen | null;
  kyc: ScreeningAcceptanceKyc | null;
}

/** The run as the acceptance record keeps it: values, not a reference. */
export function screenSnapshot(run: ScreeningRun): ScreeningAcceptanceScreen {
  return {
    runId: String(run._id),
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt,
    completedAt: run.completedAt ?? null,
    sequenceCount: run.sequenceCount ?? 0,
    unscreenedNoteCount: (run.unscreenedNotes ?? []).length,
    aclidHomologyStatus: run.aclid?.homologyStatus ?? null,
    triggeredBy: run.triggeredBy ?? null
  };
}

/**
 * What the acceptance gate tells staff. The wording is a contract with the docs and the UI, and
 * none of it names a finding, a file or a column.
 */
export const ACCEPTANCE_MESSAGES = {
  NOT_RUN: 'This job has not been screened. Press Screen before accepting it.',
  RUN_IN_PROGRESS: 'Screening is still running on this job. Accept it once the run finishes.',
  STALE: 'Screened values changed after the last screen. Press Screen before accepting this job.',
  UNSCREENED: 'Some flagged values could not be screened on the last run. Fix them, then press Screen.',
  HOMOLOGY_FAILED: 'Homology screening failed on the last run, so this job cannot be accepted. Press Screen if the job has changed, or request changes.',
  ACLID_IN_PROGRESS: 'Aclid is still screening this job. Refresh results, then accept it.',
  NO_VERDICT: 'The last screening run got no provider verdict. Press Screen before accepting this job.',
  CHECK_FAILED: 'Could not check this job’s screening. Try again, or press Screen.'
} as const;

/**
 * The states ACCEPT is gated in. An explicit list: `JobState` is a numeric ordinal, so a
 * comparison like `>=` would silently gate or ungate states added later.
 */
const GATED_STATES: JobState[] = [JobState.SUBMITTED, JobState.CHANGES_REQUESTED];

export function isAcceptanceGatedState(state: JobState): boolean {
  return GATED_STATES.includes(state);
}

export interface AcceptanceDecisionInput {
  jobState: JobState;
  newestRun: ScreeningRun | null;
  currentFingerprints: ScreeningFingerprints;
  kycState: JobKycState;
  /** The effective check's status, which words a NOT_PASSED message. */
  kycStatus?: CustomerScreeningStatus | null;
  /** The job has no owner email, so KYC cannot run and only an override can accept it. */
  kycNoEmail?: boolean;
}

type Blocked = { state: JobAcceptanceScreeningState; message: string };

/**
 * Whether the job may be accepted: its newest Screen is clear and its customer's KYC is current.
 * The Screen half blocks first and names itself in `screenState`; a KYC block leaves the Screen half CLEAR.
 * Pure; the service does the reads.
 */
export function decideAcceptanceScreening(input: AcceptanceDecisionInput): JobAcceptanceScreening {
  const S = JobAcceptanceScreeningState;
  if (!isAcceptanceGatedState(input.jobState)) return { state: S.NOT_REQUIRED, message: null, screenState: S.NOT_REQUIRED, screenMessage: null };
  const blocked = firstBlock(input);
  if (blocked) return { ...blocked, screenState: blocked.state, screenMessage: blocked.message };
  const { kycState } = input;
  if (kycState !== JobKycState.CURRENT) {
    const state = kycState === JobKycState.IN_PROGRESS ? S.IN_PROGRESS : S.NOT_PASSED;
    return { state, message: kycMessage(kycState, input.kycStatus, input.kycNoEmail), screenState: S.CLEAR, screenMessage: null };
  }
  return { state: S.CLEAR, message: null, screenState: S.CLEAR, screenMessage: null };
}

function firstBlock({ newestRun: run, currentFingerprints }: AcceptanceDecisionInput): Blocked | null {
  const S = JobAcceptanceScreeningState;
  if (!run) return { state: S.NOT_RUN, message: ACCEPTANCE_MESSAGES.NOT_RUN };
  if (!run.completedAt) return { state: S.IN_PROGRESS, message: ACCEPTANCE_MESSAGES.RUN_IN_PROGRESS };
  if (!runFingerprintMatches(run, currentFingerprints)) return { state: S.STALE, message: ACCEPTANCE_MESSAGES.STALE };
  if ((run.unscreenedNotes ?? []).length > 0) return { state: S.NOT_PASSED, message: ACCEPTANCE_MESSAGES.UNSCREENED };
  if (run.status === HomologyScreeningStatus.FAILED) return { state: S.NOT_PASSED, message: ACCEPTANCE_MESSAGES.HOMOLOGY_FAILED };

  const homologyCleared = run.status === HomologyScreeningStatus.PASSED || (run.status === HomologyScreeningStatus.UNAVAILABLE && run.sequenceCount === 0);
  if (!homologyCleared) {
    if (run.aclid?.homologyStatus === HomologyScreeningStatus.IN_PROGRESS) return { state: S.IN_PROGRESS, message: ACCEPTANCE_MESSAGES.ACLID_IN_PROGRESS };
    return { state: S.NOT_PASSED, message: ACCEPTANCE_MESSAGES.NO_VERDICT };
  }
  return null;
}
