import { HomologyScreeningStatus, JobState } from './job.model';
import { CustomerScreeningStatus, JobAcceptanceScreening, JobAcceptanceScreeningState as S } from './screening-run.model';
import { ACCEPTANCE_MESSAGES, decideAcceptanceScreening, screenSnapshot } from './screening-acceptance.util';
import { JobKycState } from './kyc-check.model';
import { KYC_MESSAGES, KYC_NO_EMAIL_MESSAGE, kycMessage } from './job-kyc.util';

const clearRun: any = {
  status: HomologyScreeningStatus.PASSED,
  completedAt: new Date(),
  sequenceCount: 2,
  fingerprint: 'fp',
  fingerprintVersion: 2,
  unscreenedNotes: [],
  aclid: { homologyStatus: HomologyScreeningStatus.PASSED }
};

const FPS = { legacy: 'legacy-fp', answers: 'fp' };
const decide = (run: any, over: Record<string, unknown> = {}): JobAcceptanceScreening =>
  decideAcceptanceScreening({ jobState: JobState.SUBMITTED, newestRun: run, currentFingerprints: FPS, kycState: JobKycState.CURRENT, ...over } as any);

const expectDecision = (run: any, state: S, message: keyof typeof ACCEPTANCE_MESSAGES | null, over: Record<string, unknown> = {}): void => {
  const result = decide(run, over);
  expect(result.state).toBe(state);
  expect(result.message).toBe(message ? ACCEPTANCE_MESSAGES[message] : null);
};

describe('decideAcceptanceScreening', () => {
  it('clears a passed run that matches the job', () => expectDecision(clearRun, S.CLEAR, null));

  it('gates CHANGES_REQUESTED too', () => expectDecision(null, S.NOT_RUN, 'NOT_RUN', { jobState: JobState.CHANGES_REQUESTED }));

  it.each([JobState.ACCEPTED, JobState.WAITING_FOR_SOW, JobState.QUEUED, JobState.IN_PROGRESS, JobState.COMPLETE, JobState.CLOSED, JobState.REJECTED, JobState.CANCELLED, JobState.CREATING])(
    'is NOT_REQUIRED for job state %s',
    (jobState) => expectDecision(null, S.NOT_REQUIRED, null, { jobState })
  );

  it('NOT_RUN with no run', () => expectDecision(null, S.NOT_RUN, 'NOT_RUN'));
  it('IN_PROGRESS while the run is open', () => expectDecision({ ...clearRun, completedAt: null }, S.IN_PROGRESS, 'RUN_IN_PROGRESS'));
  it('STALE with no fingerprint on the run', () => expectDecision({ ...clearRun, fingerprint: null }, S.STALE, 'STALE'));
  it('compares a run from before this change with the legacy fingerprint (behaviour 6)', () => {
    expectDecision({ ...clearRun, fingerprintVersion: undefined, fingerprint: 'legacy-fp' }, S.CLEAR, null);
    expectDecision({ ...clearRun, fingerprintVersion: undefined, fingerprint: 'fp' }, S.STALE, 'STALE');
  });

  it('STALE when the fingerprint differs', () => expectDecision(clearRun, S.STALE, 'STALE', { currentFingerprints: { legacy: 'legacy-fp', answers: 'other' } }));
  it('stale outranks a failed result', () =>
    expectDecision({ ...clearRun, status: HomologyScreeningStatus.FAILED }, S.STALE, 'STALE', { currentFingerprints: { legacy: 'legacy-fp', answers: 'other' } }));

  const nothing = { status: HomologyScreeningStatus.UNAVAILABLE, sequenceCount: 0 };
  it('zero sequences clears', () => expectDecision({ ...clearRun, ...nothing }, S.CLEAR, null));
  it('zero sequences with a note blocks', () => expectDecision({ ...clearRun, ...nothing, unscreenedNotes: ['x'] }, S.NOT_PASSED, 'UNSCREENED'));
  it('a passed run with a note blocks', () => expectDecision({ ...clearRun, unscreenedNotes: ['x'] }, S.NOT_PASSED, 'UNSCREENED'));
  it('treats missing unscreenedNotes as empty', () => expectDecision({ ...clearRun, unscreenedNotes: undefined }, S.CLEAR, null));
  it('homology failed', () => expectDecision({ ...clearRun, status: HomologyScreeningStatus.FAILED }, S.NOT_PASSED, 'HOMOLOGY_FAILED'));
  it('Aclid still running', () =>
    expectDecision({ ...clearRun, status: HomologyScreeningStatus.UNAVAILABLE, aclid: { homologyStatus: HomologyScreeningStatus.IN_PROGRESS } }, S.IN_PROGRESS, 'ACLID_IN_PROGRESS'));
  it('no provider verdict', () =>
    expectDecision({ ...clearRun, status: HomologyScreeningStatus.UNAVAILABLE, sequenceCount: 2, aclid: { homologyStatus: HomologyScreeningStatus.UNAVAILABLE } }, S.NOT_PASSED, 'NO_VERDICT'));

  it('no message names a finding, a filename or a column', () => {
    const run = { ...clearRun, unscreenedNotes: ['Plate: secret.csv has no column “Insert”'], detail: 'Ricin' };
    const runs = [run, { ...run, status: HomologyScreeningStatus.FAILED }, null];
    for (const r of runs) {
      const message = decide(r).message ?? '';
      expect(message).not.toContain('secret.csv');
      expect(message).not.toContain('Ricin');
    }
    for (const text of Object.values(ACCEPTANCE_MESSAGES)) expect(text).not.toMatch(/secret\.csv|Ricin/);
  });

  it('clears only when the Screen clears and KYC is CURRENT (behaviour 15)', () => {
    expect(decide(clearRun)).toEqual({ state: S.CLEAR, message: null, screenState: S.CLEAR, screenMessage: null });
  });

  it.each([
    [JobKycState.NONE, S.NOT_PASSED],
    [JobKycState.IN_PROGRESS, S.IN_PROGRESS],
    [JobKycState.NOT_AVAILABLE, S.NOT_PASSED],
    [JobKycState.NOT_PASSED, S.NOT_PASSED],
    [JobKycState.DETAILS_CHANGED, S.NOT_PASSED],
    [JobKycState.EXPIRED, S.NOT_PASSED]
  ] as const)('KYC %s blocks a cleared Screen as %s; the Screen half stays CLEAR (behaviour 15a)', (kycState, state) => {
    expect(decide(clearRun, { kycState })).toEqual({ state, message: KYC_MESSAGES[kycState], screenState: S.CLEAR, screenMessage: null });
  });

  it.each([
    [CustomerScreeningStatus.FAILED, 'KYC did not pass for this customer. Contact your biosecurity representative about next steps.'],
    [CustomerScreeningStatus.NEEDS_REVIEW, 'KYC needs review at Aclid. Refresh results once it is resolved, then accept this job.'],
    [CustomerScreeningStatus.UNAVAILABLE, 'KYC could not be completed. Run KYC again before accepting this job.'],
    [CustomerScreeningStatus.NOT_RUN, 'KYC could not be completed. Run KYC again before accepting this job.']
  ])('KYC NOT_PASSED by a %s check says the right thing and stays NOT_PASSED (amendment A1)', (kycStatus, message) => {
    const result = decide(clearRun, { kycState: JobKycState.NOT_PASSED, kycStatus });
    expect(result).toEqual({ state: S.NOT_PASSED, message, screenState: S.CLEAR, screenMessage: null });
    expect(result.message).toBe(kycMessage(JobKycState.NOT_PASSED, kycStatus));
  });

  it('a job with no customer email gets the no-email sentence, state still NOT_PASSED, Screen half CLEAR', () => {
    expect(decide(clearRun, { kycState: JobKycState.NONE, kycNoEmail: true })).toEqual({ state: S.NOT_PASSED, message: KYC_NO_EMAIL_MESSAGE, screenState: S.CLEAR, screenMessage: null });
  });

  it('the Screen half blocks first: a stale run with no KYC gives the Screen message for both', () => {
    expect(decide(clearRun, { kycState: JobKycState.NONE, currentFingerprints: { ...FPS, answers: 'other' } })).toEqual({
      state: S.STALE,
      message: ACCEPTANCE_MESSAGES.STALE,
      screenState: S.STALE,
      screenMessage: ACCEPTANCE_MESSAGES.STALE
    });
  });

  it("an old run's customer leg no longer matters", () => {
    expect(decide({ ...clearRun, customer: { status: CustomerScreeningStatus.FAILED } }).state).toBe(S.CLEAR);
  });

  it('NOT_REQUIRED outside SUBMITTED and CHANGES_REQUESTED, both halves (behaviour 17)', () => {
    expect(decide(null, { jobState: JobState.ACCEPTED, kycState: JobKycState.NONE })).toEqual({
      state: S.NOT_REQUIRED,
      message: null,
      screenState: S.NOT_REQUIRED,
      screenMessage: null
    });
  });

  it('carries the design text, and no message names the old buttons or the customer leg', () => {
    expect(ACCEPTANCE_MESSAGES.NOT_RUN).toBe('This job has not been screened. Press Screen before accepting it.');
    expect(ACCEPTANCE_MESSAGES.STALE).toBe('Screened values changed after the last screen. Press Screen before accepting this job.');
    for (const text of Object.values(ACCEPTANCE_MESSAGES)) expect(text).not.toMatch(/[Rr]erun screening|[Rr]un screening|Customer screening/);
  });
});

describe('screenSnapshot', () => {
  const run: any = { ...clearRun, _id: 'run-1', status: HomologyScreeningStatus.UNAVAILABLE, sequenceCount: 0, trigger: 'RERUN', startedAt: new Date(), triggeredBy: 'Sam' };

  it('copies how many notes the run could not screen, so the record reads a blocked zero-sequence run as the card does (F29)', () => {
    expect(screenSnapshot({ ...run, unscreenedNotes: ["Could not read the job's sequences: boom", 'Plate: a.csv could not be read'] })).toMatchObject({ unscreenedNoteCount: 2 });
  });

  it('a run with no notes freezes 0, whether its notes are empty or missing (F29)', () => {
    expect(screenSnapshot({ ...run, unscreenedNotes: [] })).toMatchObject({ unscreenedNoteCount: 0 });
    expect(screenSnapshot({ ...run, unscreenedNotes: undefined })).toMatchObject({ unscreenedNoteCount: 0 });
  });

  it("copies the Aclid leg's status, so the record reads a screen Aclid was still running as the card does (F30)", () => {
    const pending = { ...run, sequenceCount: 2, aclid: { homologyStatus: HomologyScreeningStatus.IN_PROGRESS } };
    expect(screenSnapshot(pending)).toMatchObject({ status: HomologyScreeningStatus.UNAVAILABLE, aclidHomologyStatus: HomologyScreeningStatus.IN_PROGRESS });
    expect(screenSnapshot({ ...run, aclid: { homologyStatus: HomologyScreeningStatus.PASSED } })).toMatchObject({ aclidHomologyStatus: HomologyScreeningStatus.PASSED });
  });

  it('a run with no Aclid leg freezes null (F30)', () => {
    expect(screenSnapshot({ ...run, aclid: null })).toMatchObject({ aclidHomologyStatus: null });
    expect(screenSnapshot({ ...run, aclid: undefined })).toMatchObject({ aclidHomologyStatus: null });
  });
});
