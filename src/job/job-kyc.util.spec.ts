import { CustomerScreeningStatus } from './screening-run.model';
import { JobKycState } from './kyc-check.model';
import { decideJobKycState, KYC_MESSAGES, KYC_VALID_DAYS, kycCustomerEmail, kycDetailsFingerprint } from './job-kyc.util';
import { screeningCustomerDetails } from './screening-fingerprint.util';

const NOW = new Date('2026-12-08T12:00:00Z');
const DAY = 86_400_000;
const FP = kycDetailsFingerprint({ name: 'Ada', company: 'BU', email: 'a@bu.edu' });
const passed = (over: Record<string, unknown> = {}): any => ({ status: CustomerScreeningStatus.PASSED, detailsFingerprint: FP, completedAt: new Date(NOW.getTime() - DAY), ...over });

describe('kycCustomerEmail (behaviour 11, Review Focus 1, 2)', () => {
  it('trims and lowercases the owner email', () => expect(kycCustomerEmail({ email: '  Ada@BU.edu ' } as any)).toBe('ada@bu.edu'));
  it('is empty when the job has none', () => {
    expect(kycCustomerEmail({ email: undefined } as any)).toBe('');
    expect(kycCustomerEmail({ email: '   ' } as any)).toBe('');
  });
});

describe('kycDetailsFingerprint', () => {
  it('is stable for the same details and changes with any one of them', () => {
    expect(kycDetailsFingerprint({ name: 'Ada', company: 'BU', email: 'a@bu.edu' })).toBe(FP);
    for (const changed of [{ name: 'Ada L' }, { company: 'MIT' }, { email: 'ada@bu.edu' }, { email: null }]) {
      expect(kycDetailsFingerprint({ name: 'Ada', company: 'BU', email: 'a@bu.edu', ...changed })).not.toBe(FP);
    }
  });
  it('takes the details as screeningCustomerDetails gives them', () => {
    expect(kycDetailsFingerprint(screeningCustomerDetails({ clientDisplayName: ' Ada ', institute: 'BU', email: 'a@bu.edu' } as any))).toBe(FP);
  });
});

describe('decideJobKycState (behaviour 12)', () => {
  it('NONE without a check', () => expect(decideJobKycState(null, FP, NOW)).toBe(JobKycState.NONE));
  it('CURRENT: passed, same details, within 365 days', () => expect(decideJobKycState(passed(), FP, NOW)).toBe(JobKycState.CURRENT));
  it('CURRENT at exactly 365 days; EXPIRED one millisecond later', () => {
    expect(decideJobKycState(passed({ completedAt: new Date(NOW.getTime() - KYC_VALID_DAYS * DAY) }), FP, NOW)).toBe(JobKycState.CURRENT);
    expect(decideJobKycState(passed({ completedAt: new Date(NOW.getTime() - KYC_VALID_DAYS * DAY - 1) }), FP, NOW)).toBe(JobKycState.EXPIRED);
  });
  it('EXPIRED when a pass has no completedAt', () => expect(decideJobKycState(passed({ completedAt: null }), FP, NOW)).toBe(JobKycState.EXPIRED));
  it('DETAILS_CHANGED when the details differ, even when also expired (Review Focus 3)', () => {
    expect(decideJobKycState(passed(), 'other', NOW)).toBe(JobKycState.DETAILS_CHANGED);
    expect(decideJobKycState(passed({ completedAt: new Date(NOW.getTime() - 400 * DAY) }), 'other', NOW)).toBe(JobKycState.DETAILS_CHANGED);
  });
  it.each([
    [CustomerScreeningStatus.IN_PROGRESS, JobKycState.IN_PROGRESS],
    [CustomerScreeningStatus.NOT_AVAILABLE, JobKycState.NOT_AVAILABLE],
    [CustomerScreeningStatus.FAILED, JobKycState.NOT_PASSED],
    [CustomerScreeningStatus.NEEDS_REVIEW, JobKycState.NOT_PASSED],
    [CustomerScreeningStatus.UNAVAILABLE, JobKycState.NOT_PASSED],
    [CustomerScreeningStatus.NOT_RUN, JobKycState.NOT_PASSED]
  ])('%s reads %s, whatever the details', (status, state) => expect(decideJobKycState(passed({ status }), 'other', NOW)).toBe(state));
});

describe('KYC_MESSAGES (behaviour 15)', () => {
  it('carries the design text', () => {
    expect(KYC_MESSAGES).toEqual({
      NONE: 'KYC has not been run for this customer. Run KYC before accepting this job.',
      IN_PROGRESS: 'KYC is still in progress. Refresh results, then accept this job.',
      NOT_AVAILABLE: "KYC is not available on the lab's Aclid account. An Administrator can override screening to accept this job.",
      NOT_PASSED: 'KYC did not pass for this customer. Contact your biosecurity representative about next steps.',
      DETAILS_CHANGED: "The customer's name, institute or email changed after the last KYC. Run KYC before accepting this job.",
      EXPIRED: "The customer's last KYC is more than 12 months old. Run KYC before accepting this job."
    });
  });
});
