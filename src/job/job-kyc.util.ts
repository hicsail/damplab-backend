import { createHash } from 'crypto';
import { Job } from './job.model';
import { JobKycState, KycCheck } from './kyc-check.model';
import { CustomerScreeningStatus } from './screening-run.model';
import { ScreeningCustomerDetails } from './screening-fingerprint.util';

/** How long a passed KYC stays current. */
export const KYC_VALID_DAYS = 365;

export const KYC_MESSAGES: Record<Exclude<JobKycState, JobKycState.CURRENT>, string> = {
  NONE: 'KYC has not been run for this customer. Run KYC before accepting this job.',
  IN_PROGRESS: 'KYC is still in progress. Refresh results, then accept this job.',
  NOT_AVAILABLE: "KYC is not available on the lab's Aclid account. An Administrator can override screening to accept this job.",
  NOT_PASSED: 'KYC did not pass for this customer. Contact your biosecurity representative about next steps.',
  DETAILS_CHANGED: "The customer's name, institute or email changed after the last KYC. Run KYC before accepting this job.",
  EXPIRED: "The customer's last KYC is more than 12 months old. Run KYC before accepting this job."
};

export const KYC_NEEDS_REVIEW_MESSAGE = 'KYC needs review at Aclid. Refresh results once it is resolved, then accept this job.';
export const KYC_NO_EMAIL_MESSAGE = 'This job has no customer email, so KYC cannot run. An Administrator can override screening to accept this job.';
export const KYC_INCOMPLETE_MESSAGE = 'KYC could not be completed. Run KYC again before accepting this job.';

/**
 * The sentence for a KYC state that blocks acceptance. NOT_PASSED splits by the check's status: only
 * FAILED says the customer did not pass. A job with no customer email (state NONE) gets its own sentence, since KYC cannot run for it. Both `jobKyc` and the acceptance gate use this, so they cannot disagree.
 */
export function kycMessage(state: Exclude<JobKycState, JobKycState.CURRENT>, checkStatus?: CustomerScreeningStatus | null, noEmail = false): string {
  if (noEmail && state === JobKycState.NONE) return KYC_NO_EMAIL_MESSAGE;
  if (state === JobKycState.NOT_PASSED) {
    if (checkStatus === CustomerScreeningStatus.NEEDS_REVIEW) return KYC_NEEDS_REVIEW_MESSAGE;
    if (checkStatus === CustomerScreeningStatus.UNAVAILABLE || checkStatus === CustomerScreeningStatus.NOT_RUN) return KYC_INCOMPLETE_MESSAGE;
  }
  return KYC_MESSAGES[state];
}

/** The key checks pool on: the owner's email, trimmed and lowercased. Empty when the job has none, which must never match. */
export function kycCustomerEmail(job: Pick<Job, 'email'>): string {
  return (job.email ?? '').trim().toLowerCase();
}

export function kycDetailsFingerprint(details: ScreeningCustomerDetails): string {
  return createHash('sha256')
    .update(JSON.stringify({ name: details.name, company: details.company, email: details.email }))
    .digest('hex');
}

/** The job's KYC state from the customer's newest check. A passed check whose details changed reads DETAILS_CHANGED even when also expired. */
export function decideJobKycState(check: Pick<KycCheck, 'status' | 'detailsFingerprint' | 'completedAt'> | null, currentDetailsFingerprint: string, now: Date): JobKycState {
  if (!check) return JobKycState.NONE;
  if (check.status === CustomerScreeningStatus.IN_PROGRESS) return JobKycState.IN_PROGRESS;
  if (check.status === CustomerScreeningStatus.NOT_AVAILABLE) return JobKycState.NOT_AVAILABLE;
  if (check.status !== CustomerScreeningStatus.PASSED) return JobKycState.NOT_PASSED;
  if (check.detailsFingerprint !== currentDetailsFingerprint) return JobKycState.DETAILS_CHANGED;
  if (!check.completedAt || now.getTime() - new Date(check.completedAt).getTime() > KYC_VALID_DAYS * 86_400_000) return JobKycState.EXPIRED;
  return JobKycState.CURRENT;
}
