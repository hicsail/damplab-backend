import { BadRequestException, NotFoundException } from '@nestjs/common';
import { JobState } from './job.model';
import { ScreeningRunResolver } from './screening-run.resolver';

const JOB = '65a1b2c3d4e5f60718293a4b';

const build = (
  job: unknown = { _id: JOB, state: 1 }
): {
  resolver: ScreeningRunResolver;
  runs: { findForJob: jest.Mock; findById: jest.Mock };
  jobScreening: { acceptanceScreening: jest.Mock };
  jobService: { findById: jest.Mock };
  acceptances: { findForJob: jest.Mock };
  sequenceTexts: { findForRun: jest.Mock };
} => {
  const runs = { findForJob: jest.fn(async () => [{ _id: 'r2' }, { _id: 'r1' }]), findById: jest.fn(async () => ({ _id: 'r1', aclid: { raw: { id: 'scr_1' } } })) };
  const jobScreening = { acceptanceScreening: jest.fn<Promise<any>, any[]>(async () => ({ state: 'NOT_RUN', message: 'not screened' })) };
  const jobService = { findById: jest.fn(async () => job) };
  const acceptances = { findForJob: jest.fn(async () => [{ _id: 'a2' }, { _id: 'a1' }]) };
  const sequenceTexts = { findForRun: jest.fn(async () => [{ name: 'a', sequence: 'ATG' }]) };
  return {
    resolver: new ScreeningRunResolver(runs as any, jobScreening as any, jobService as any, acceptances as any, sequenceTexts as any),
    runs,
    jobScreening,
    jobService,
    acceptances,
    sequenceTexts
  };
};

describe('ScreeningRunResolver (biosecurity-update behaviours 8, 9)', () => {
  it('lists a job’s runs as the service orders them (newest first)', async () => {
    const { resolver, runs } = build();
    await expect(resolver.jobScreeningRuns(JOB)).resolves.toEqual([{ _id: 'r2' }, { _id: 'r1' }]);
    expect(runs.findForJob).toHaveBeenCalledWith(JOB);
  });

  it('returns one run with its raw report', async () => {
    const { resolver } = build();
    await expect(resolver.screeningRun('r1')).resolves.toMatchObject({ aclid: { raw: { id: 'scr_1' } } });
  });
});

describe('ScreeningRunResolver.jobAcceptanceScreening (aclid-customer-screening behaviours 7, 14)', () => {
  it("returns the service's answer", async () => {
    const { resolver, jobScreening } = build();
    await expect(resolver.jobAcceptanceScreening(JOB)).resolves.toEqual({ state: 'NOT_RUN', message: 'not screened' });
    expect(jobScreening.acceptanceScreening).toHaveBeenCalledWith({ _id: JOB, state: 1 });
    expect(jobScreening.acceptanceScreening.mock.calls[0]).toHaveLength(1);
  });

  it('NotFound for a missing job', async () => {
    const { resolver, jobScreening } = build(null);
    await expect(resolver.jobAcceptanceScreening(JOB)).rejects.toBeInstanceOf(NotFoundException);
    expect(jobScreening.acceptanceScreening).not.toHaveBeenCalled();
  });
});

describe('jobScreeningFreshness (biosecurity-evaluate-and-tweak behaviour 7)', () => {
  it('answers for the job, and 404s a missing one', async () => {
    const freshness = { changedSinceLastScreen: true, lastScreenedAt: new Date('2026-12-01T15:00:00Z') };
    const jobScreening: any = { screeningFreshness: jest.fn(async () => freshness) };
    const job = { _id: 'job-1', state: JobState.SUBMITTED };
    const resolver = new ScreeningRunResolver({} as any, jobScreening, { findById: jest.fn(async () => job) } as any, {} as any, {} as any);
    await expect(resolver.jobScreeningFreshness('job-1')).resolves.toBe(freshness);
    expect(jobScreening.screeningFreshness).toHaveBeenCalledWith(job);
    const missing = new ScreeningRunResolver({} as any, jobScreening, { findById: jest.fn(async () => null) } as any, {} as any, {} as any);
    await expect(missing.jobScreeningFreshness('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('KYC operations (biosecurity-evaluate-and-tweak behaviours 9, 10, 12)', () => {
  const staff: any = { sub: 's1', name: 'Sam Staff', email: 'sam@bu.edu', preferred_username: 'sam' };
  const kyc = { state: 'CURRENT', message: null, check: null, fromJobId: null, fromJobName: null };
  const make = (job: any): { resolver: ScreeningRunResolver; jobScreening: any } => {
    const jobScreening: any = { runKyc: jest.fn(async () => kyc), jobKyc: jest.fn(async () => kyc) };
    return { jobScreening, resolver: new ScreeningRunResolver({} as any, jobScreening, { findById: jest.fn(async () => job) } as any, {} as any, {} as any) };
  };

  it('runJobKyc runs KYC as the caller', async () => {
    const job = { _id: 'job-1', state: JobState.SUBMITTED, email: 'a@bu.edu' };
    const { resolver, jobScreening } = make(job);
    await expect(resolver.runJobKyc('job-1', staff)).resolves.toBe(kyc);
    expect(jobScreening.runKyc).toHaveBeenCalledWith(job, 'Sam Staff');
  });

  it('runJobKyc refuses a job in CREATING (behaviour 10)', async () => {
    const { resolver, jobScreening } = make({ _id: 'job-1', state: JobState.CREATING, email: 'a@bu.edu' });
    await expect(resolver.runJobKyc('job-1', staff)).rejects.toThrow(new BadRequestException('Submit the job before running KYC.'));
    expect(jobScreening.runKyc).not.toHaveBeenCalled();
  });

  it('runJobKyc refuses a job with no customer email (Review Focus 1)', async () => {
    const { resolver, jobScreening } = make({ _id: 'job-1', state: JobState.SUBMITTED, email: '  ' });
    await expect(resolver.runJobKyc('job-1', staff)).rejects.toThrow(new BadRequestException('This job has no customer email to run KYC against.'));
    expect(jobScreening.runKyc).not.toHaveBeenCalled();
  });

  it('jobKyc answers for the job; both 404 a missing one', async () => {
    const job = { _id: 'job-1', state: JobState.ACCEPTED, email: 'a@bu.edu' };
    const { resolver, jobScreening } = make(job);
    await expect(resolver.jobKyc('job-1')).resolves.toBe(kyc);
    expect(jobScreening.jobKyc).toHaveBeenCalledWith(job);
    const missing = make(null).resolver;
    await expect(missing.jobKyc('x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(missing.runJobKyc('x', staff)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('jobScreeningAcceptances and screeningRunSequences (biosecurity-evaluate-and-tweak A3)', () => {
  it('lists a job’s acceptance records as the service orders them (newest first)', async () => {
    const { resolver, acceptances } = build();
    await expect(resolver.jobScreeningAcceptances(JOB)).resolves.toEqual([{ _id: 'a2' }, { _id: 'a1' }]);
    expect(acceptances.findForJob).toHaveBeenCalledWith(JOB);
  });

  it('returns a run’s screened sequence text', async () => {
    const { resolver, sequenceTexts } = build();
    await expect(resolver.screeningRunSequences('r1')).resolves.toEqual([{ name: 'a', sequence: 'ATG' }]);
    expect(sequenceTexts.findForRun).toHaveBeenCalledWith('r1');
  });

  it('the runs list never reads the texts', async () => {
    const { resolver, sequenceTexts } = build();
    await resolver.jobScreeningRuns(JOB);
    await resolver.screeningRun('r1');
    expect(sequenceTexts.findForRun).not.toHaveBeenCalled();
  });
});
