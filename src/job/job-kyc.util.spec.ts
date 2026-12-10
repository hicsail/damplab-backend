import { CustomerScreeningStatus } from './screening-run.model';
import { JobKycState } from './kyc-check.model';
import {
  decideJobKycState,
  KYC_INCOMPLETE_MESSAGE,
  KYC_MESSAGES,
  KYC_NO_EMAIL_MESSAGE,
  KYC_NEEDS_REVIEW_MESSAGE,
  kycMessage,
  KYC_VALID_DAYS,
  kycCustomerEmail,
  kycDetailsFingerprint
} from './job-kyc.util';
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
  it('is pinned to a literal sha256 of {name, company, email} (changing it re-flags every stored check)', () => {
    expect(kycDetailsFingerprint({ name: 'Ada', company: 'BU', email: 'a@bu.edu' })).toBe('156a610236670756a8dac1c74906e37f5bcf89c5f4e9776cb940442f4480afa0');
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

describe('kycMessage (amendment A1)', () => {
  it('a NONE job with no customer email says KYC cannot run and who can accept it; other states and emailed jobs are unchanged', () => {
    expect(kycMessage(JobKycState.NONE, null, true)).toBe('This job has no customer email, so KYC cannot run. An Administrator can override screening to accept this job.');
    expect(kycMessage(JobKycState.NONE, null, true)).toBe(KYC_NO_EMAIL_MESSAGE);
    expect(kycMessage(JobKycState.NONE, null, false)).toBe(KYC_MESSAGES.NONE);
    expect(kycMessage(JobKycState.EXPIRED, null, true)).toBe(KYC_MESSAGES.EXPIRED);
  });
  it('FAILED keeps the did-not-pass sentence', () => expect(kycMessage(JobKycState.NOT_PASSED, CustomerScreeningStatus.FAILED)).toBe(KYC_MESSAGES.NOT_PASSED));
  it('NEEDS_REVIEW asks staff to refresh once Aclid resolves it', () => {
    expect(kycMessage(JobKycState.NOT_PASSED, CustomerScreeningStatus.NEEDS_REVIEW)).toBe('KYC needs review at Aclid. Refresh results once it is resolved, then accept this job.');
    expect(KYC_NEEDS_REVIEW_MESSAGE).toBe(kycMessage(JobKycState.NOT_PASSED, CustomerScreeningStatus.NEEDS_REVIEW));
  });
  it.each([CustomerScreeningStatus.UNAVAILABLE, CustomerScreeningStatus.NOT_RUN])('%s says KYC could not be completed', (status) => {
    expect(kycMessage(JobKycState.NOT_PASSED, status)).toBe('KYC could not be completed. Run KYC again before accepting this job.');
    expect(KYC_INCOMPLETE_MESSAGE).toBe(kycMessage(JobKycState.NOT_PASSED, status));
  });
  it('other states ignore the check status', () => {
    expect(kycMessage(JobKycState.NONE, CustomerScreeningStatus.NEEDS_REVIEW)).toBe(KYC_MESSAGES.NONE);
    expect(kycMessage(JobKycState.EXPIRED, null)).toBe(KYC_MESSAGES.EXPIRED);
  });
});
