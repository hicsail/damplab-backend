import { getModelToken } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import { ScreeningRun } from '../../src/job/screening-run.model';
import { kycCustomerEmail, kycDetailsFingerprint } from '../../src/job/job-kyc.util';
import { screeningCustomerDetails } from '../../src/job/screening-fingerprint.util';
import { gql, gqlRaw, resetDb, seedService, startTestApp, stopTestApp, TestApp, workflowInput } from './harness';
import * as F from './sow-flow';

/**
 * The acceptance gate end to end: this suite runs with the real acceptance gate and the real
 * (switched-off) background screen. Submission screens nothing on its own: each job is screened
 * by staff's Screen (`F.screenJob`). setup-env.ts blanks every Aclid key, so a screen of the
 * fixtures, which flag nothing, completes with zero sequences and clears the Screen half.
 * A passed KYC is seeded straight into `kyc_checks`: a real one needs Aclid.
 *
 * Booting the real app also proves the Nest wiring (KycCheck, JobScreeningService, JobReviewService).
 */

jest.setTimeout(60000);

describe('acceptance screening gate', () => {
  let ctx: TestApp;
  let serviceId: string;

  beforeAll(async () => {
    ctx = await startTestApp({ realScreeningGate: true, backgroundScreening: true });
  });
  afterAll(async () => {
    await stopTestApp(ctx);
  });
  beforeEach(async () => {
    await resetDb(ctx);
    serviceId = await seedService(ctx);
  });

  const db = (): mongoose.mongo.Db => ctx.connection.db!;
  const gate = async (jobId: string): Promise<any> =>
    (await gql(ctx, 'staff', `query ($jobId: ID!) { jobAcceptanceScreening(jobId: $jobId) { state message screenState screenMessage } }`, { jobId })).jobAcceptanceScreening;
  const kyc = async (jobId: string): Promise<any> => (await gql(ctx, 'staff', `query ($jobId: ID!) { jobKyc(jobId: $jobId) { state message fromJobId fromJobName } }`, { jobId })).jobKyc;
  const runsOf = async (jobId: string): Promise<any[]> =>
    (await gql(ctx, 'staff', `query ($jobId: ID!) { jobScreeningRuns(jobId: $jobId) { trigger triggeredBy completedAt sequenceCount fingerprintVersion customer { status } } }`, { jobId }))
      .jobScreeningRuns;
  /** A submitted job, then staff's Screen: nothing screens on its own, so every job here is screened explicitly. */
  const submit = async (name?: string): Promise<string> => {
    const { id } = await F.createJob(ctx, 'customer', [workflowInput(serviceId)], name);
    await F.screenJob(ctx, id);
    return id;
  };
  /** A passed KYC for this job's customer, shaped as runJobKyc writes one against a live Aclid. */
  const passKyc = async (jobId: string): Promise<void> => {
    const job = await db()
      .collection('jobs')
      .findOne({ _id: new mongoose.Types.ObjectId(jobId) });
    const details = screeningCustomerDetails(job as any);
    await db()
      .collection('kyc_checks')
      .insertOne({
        jobId: new mongoose.Types.ObjectId(jobId),
        customerEmail: kycCustomerEmail(job as any),
        ...details,
        detailsFingerprint: kycDetailsFingerprint(details),
        screenId: null,
        status: 'PASSED',
        requesterId: 'req_seeded',
        verdict: 'no_issues_found',
        decisionStatus: null,
        checks: null,
        counts: null,
        raw: null,
        detail: null,
        triggeredBy: 'Seeded',
        startedAt: new Date(),
        completedAt: new Date()
      });
  };
  const journalRows = async (): Promise<number> => (await db().collection('jobreviewoperations').countDocuments({})) as number;

  it('submission starts no screen: the gate reads NOT_RUN until staff press Screen (behaviours 4, 5)', async () => {
    const { id } = await F.createJob(ctx, 'customer', [workflowInput(serviceId)]);
    // createJob's background screen is a no-op with the switch off; give an errant one time to show itself.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await runsOf(id)).toHaveLength(0);
    const message = 'This job has not been screened. Press Screen before accepting it.';
    expect(await gate(id)).toMatchObject({ state: 'NOT_RUN', message, screenState: 'NOT_RUN', screenMessage: message });
    await F.screenJob(ctx, id);
    const runs = await runsOf(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: 'RERUN', sequenceCount: 0, fingerprintVersion: 2, customer: null });
  });

  it('a screened job with no KYC is refused with the KYC message; the Screen half reads CLEAR (behaviours 15, 15a)', async () => {
    const jobId = await submit();
    expect(await gate(jobId)).toEqual({ state: 'NOT_PASSED', message: 'KYC has not been run for this customer. Run KYC before accepting this job.', screenState: 'CLEAR', screenMessage: null });
    expect(await F.reviewJobError(ctx, 'staff', jobId, 'ACCEPT', 'op-no-kyc')).toContain('Run KYC before accepting');
    expect((await F.jobState(ctx, 'staff', jobId)).state).toBe('SUBMITTED');
    expect(await journalRows()).toBe(0);
  });

  it('runJobKyc with Aclid unconfigured writes one NOT_RUN check and still blocks (behaviour 10)', async () => {
    const jobId = await submit();
    const result = (await gql(ctx, 'staff', `mutation ($jobId: ID!) { runJobKyc(jobId: $jobId) { state check { status customerEmail detail } } }`, { jobId })).runJobKyc;
    expect(result).toEqual({ state: 'NOT_PASSED', check: { status: 'NOT_RUN', customerEmail: 'client@bu.test', detail: 'Aclid is not configured' } });
    expect(await db().collection('kyc_checks').countDocuments({})).toBe(1);
    expect((await gate(jobId)).state).toBe('NOT_PASSED');
  });

  it("a passed KYC from the customer's other job clears this one, and names that job (behaviour 11)", async () => {
    const first = await submit('First order');
    await passKyc(first);
    const second = await submit('Second order');
    expect(await kyc(second)).toEqual({ state: 'CURRENT', message: null, fromJobId: first, fromJobName: 'First order' });
    expect(await gate(second)).toEqual({ state: 'CLEAR', message: null, screenState: 'CLEAR', screenMessage: null });
    expect((await F.reviewJob(ctx, 'staff', second, 'ACCEPT', 'op-reuse')).state).toBe('ACCEPTED');
  });

  it('with no run the Screen half blocks first, with the Press Screen message, until staff press Screen', async () => {
    const jobId = await submit();
    await passKyc(jobId);
    await ctx.app.get<mongoose.Model<any>>(getModelToken(ScreeningRun.name)).deleteMany({});
    const message = 'This job has not been screened. Press Screen before accepting it.';
    expect(await gate(jobId)).toEqual({ state: 'NOT_RUN', message, screenState: 'NOT_RUN', screenMessage: message });
    expect(await F.reviewJobError(ctx, 'staff', jobId, 'ACCEPT', 'op-no-run')).toContain('Press Screen before accepting');
    await F.screenJob(ctx, jobId);
    expect((await gate(jobId)).state).toBe('CLEAR');
  });

  it('jobScreeningFreshness reads unchanged after the Screen button (behaviour 7)', async () => {
    const jobId = await submit();
    const data = await gql(ctx, 'staff', `query ($jobId: ID!) { jobScreeningFreshness(jobId: $jobId) { changedSinceLastScreen lastScreenedAt } }`, { jobId });
    expect(data.jobScreeningFreshness.changedSinceLastScreen).toBe(false);
    expect(data.jobScreeningFreshness.lastScreenedAt).toEqual(expect.any(String));
  });

  it('customers can read none of it and cannot run KYC', async () => {
    const jobId = await submit();
    for (const query of [
      `query ($jobId: ID!) { jobAcceptanceScreening(jobId: $jobId) { state } }`,
      `query ($jobId: ID!) { jobKyc(jobId: $jobId) { state } }`,
      `query ($jobId: ID!) { jobScreeningFreshness(jobId: $jobId) { changedSinceLastScreen } }`,
      `mutation ($jobId: ID!) { runJobKyc(jobId: $jobId) { state } }`
    ]) {
      const body = await gqlRaw(ctx, 'customer', query, { jobId });
      expect(body.errors?.[0]?.message).toMatch(/permission|role|forbidden/i);
    }
    expect(await db().collection('kyc_checks').countDocuments({})).toBe(0);
  });

  it('a job already accepted reads NOT_REQUIRED, and re-accepting needs neither half (behaviour 17)', async () => {
    const jobId = await submit();
    await passKyc(jobId);
    await F.reviewJob(ctx, 'staff', jobId, 'ACCEPT', 'op-first');
    await db().collection('screening_runs').deleteMany({});
    await db().collection('kyc_checks').deleteMany({});
    expect(await gate(jobId)).toEqual({ state: 'NOT_REQUIRED', message: null, screenState: 'NOT_REQUIRED', screenMessage: null });
    expect((await F.reviewJob(ctx, 'staff', jobId, 'ACCEPT', 'op-again')).state).toBe('ACCEPTED');
  });

  it('withdrawing acceptance gates the next accept against both halves', async () => {
    const jobId = await submit();
    await passKyc(jobId);
    await F.reviewJob(ctx, 'staff', jobId, 'ACCEPT', 'op-w1');
    await gql(ctx, 'staff', `mutation ($input: WithdrawJobInput!) { withdrawJobAcceptance(input: $input) { id state } }`, { input: { operationId: 'op-wd', jobId, reason: 'Needs another look' } });
    expect((await F.jobState(ctx, 'staff', jobId)).state).toBe('SUBMITTED');
    expect((await gate(jobId)).state).toBe('CLEAR');
    await db().collection('kyc_checks').deleteMany({});
    expect((await gate(jobId)).state).toBe('NOT_PASSED');
    expect(await F.reviewJobError(ctx, 'staff', jobId, 'ACCEPT', 'op-w2')).toContain('Run KYC before accepting');
  });

  it('staff can override a job with neither half, and the staff-only activity says so (behaviour 16, A2)', async () => {
    const jobId = await submit();
    await db().collection('screening_runs').deleteMany({});
    const accepted = await gql(ctx, 'staff', `mutation ($input: ReviewJobInput!) { reviewJob(input: $input) { id state } }`, {
      input: { operationId: 'op-override', jobId, decision: 'ACCEPT', overrideScreening: true }
    });
    expect(accepted.reviewJob.state).toBe('ACCEPTED');
    const activity = await db().collection('activity_events').findOne({ operationId: 'JOB_REVIEWED:op-override' });
    // The customer-visible text reads Accepted; the override is one staff-only entry (amendment A2).
    expect(activity?.message).toBe('Job review decision: Accepted');
    const overridden = await db().collection('activity_events').find({ operationId: 'JOB_SCREENING_OVERRIDDEN:op-override' }).toArray();
    expect(overridden).toHaveLength(1);
    expect(overridden[0]).toMatchObject({ type: 'JOB_SCREENING_OVERRIDDEN', staffOnly: true, jobId });
    expect(overridden[0].message).toMatch(/^Accepted with screening override: /);

    // Pressing KYC once: Aclid is unconfigured here, so it records NOT_RUN as one more staff-only entry.
    await gql(ctx, 'staff', `mutation ($jobId: ID!) { runJobKyc(jobId: $jobId) { state } }`, { jobId });

    // Read as the customer (A2): the override and the KYC run never appear, and the decision reads as a plain acceptance.
    const timeline = async (actor: 'staff' | 'customer'): Promise<any[]> =>
      (await gql(ctx, actor, `query ($jobId: ID!) { jobActivityTimeline(jobId: $jobId) { type message } }`, { jobId })).jobActivityTimeline;
    const asCustomer = await timeline('customer');
    expect(asCustomer.map((e) => e.type)).not.toContain('JOB_SCREENING_OVERRIDDEN');
    expect(asCustomer.map((e) => e.message)).toContain('Job review decision: Accepted');
    expect(asCustomer.map((e) => e.message)).not.toContain('KYC run: Not run');
    expect(asCustomer.some((e) => /override/i.test(e.message ?? ''))).toBe(false);
    const asStaff = await timeline('staff');
    expect(asStaff.map((e) => e.type)).toContain('JOB_SCREENING_OVERRIDDEN');
    expect(asStaff.map((e) => e.message)).toContain('KYC run: Not run');

    // The version history the customer reads says Accepted, never the override.
    const versions: Array<{ note?: string }> = (await gql(ctx, 'customer', `query ($id: ID!) { ownJobById(id: $id) { versions { note } } }`, { id: jobId })).ownJobById.versions;
    expect(versions.map((v) => v.note)).toContain('Accepted');
    expect(versions.some((v) => /override/i.test(v.note ?? ''))).toBe(false);
  });

  it('accepting freezes a record staff can read, with values copied; a customer is refused (A3)', async () => {
    const jobId = await submit();
    await passKyc(jobId);
    // The Aclid leg the configured zero-target path writes. The fixture runs unconfigured, so the run has none (F30).
    const run = (await db()
      .collection('screening_runs')
      .findOne({ jobId: new mongoose.Types.ObjectId(jobId) }, { sort: { startedAt: -1 } }))!;
    await db()
      .collection('screening_runs')
      .updateOne({ _id: run._id }, { $set: { aclid: { screenId: null, homologyStatus: 'UNAVAILABLE', detail: 'No screenable sequences' } } });
    await F.reviewJob(ctx, 'staff', jobId, 'ACCEPT', 'op-record');
    const query = `query ($jobId: ID!) { jobScreeningAcceptances(jobId: $jobId) {
      id jobId operationId acceptedAt acceptedByName acceptedJobVersionNumber overridden gateState gateMessage
      screen { runId status trigger sequenceCount unscreenedNoteCount aclidHomologyStatus triggeredBy }
      kyc { checkId state status verdict fromJobId fromJobName name email triggeredBy }
    } }`;
    const records = (await gql(ctx, 'staff', query, { jobId })).jobScreeningAcceptances;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      jobId,
      operationId: 'op-record',
      overridden: false,
      gateState: 'CLEAR',
      gateMessage: null,
      screen: { status: 'UNAVAILABLE', trigger: 'RERUN', sequenceCount: 0, unscreenedNoteCount: 0, aclidHomologyStatus: 'UNAVAILABLE' },
      kyc: { state: 'CURRENT', status: 'PASSED', verdict: 'no_issues_found', fromJobId: null, triggeredBy: 'Seeded', email: 'client@bu.test' }
    });
    expect(records[0].acceptedAt).toEqual(expect.any(String));
    expect(records[0].acceptedByName).toEqual(expect.any(String));

    // Values are copied: a later change to the check leaves the record alone.
    await db()
      .collection('kyc_checks')
      .updateMany({}, { $set: { status: 'FAILED', verdict: 'changed' } });
    expect((await gql(ctx, 'staff', query, { jobId })).jobScreeningAcceptances[0].kyc).toMatchObject({ status: 'PASSED', verdict: 'no_issues_found' });

    // The Aclid leg's status is stored on the record, not only served (F30).
    expect((await db().collection('screening_acceptances').findOne({}))?.screen.aclidHomologyStatus).toBe('UNAVAILABLE');

    // A record written before the Screen half kept its note count reads 0 (F29), and its Aclid status null (F30).
    await db()
      .collection('screening_acceptances')
      .updateMany({}, { $unset: { 'screen.unscreenedNoteCount': '', 'screen.aclidHomologyStatus': '' } });
    const stored = (await db().collection('screening_acceptances').findOne({}))?.screen;
    expect(stored).not.toHaveProperty('unscreenedNoteCount');
    expect(stored).not.toHaveProperty('aclidHomologyStatus');
    const oldScreen = (await gql(ctx, 'staff', query, { jobId })).jobScreeningAcceptances[0].screen;
    expect(oldScreen.unscreenedNoteCount).toBe(0);
    expect(oldScreen.aclidHomologyStatus).toBeNull();

    const refused = await gqlRaw(ctx, 'customer', query, { jobId });
    expect(refused.errors?.[0]?.message).toMatch(/permission|role|forbidden/i);
    expect(refused.data?.jobScreeningAcceptances ?? null).toBeNull();
  });

  it('an override accept records overridden; a later re-accept adds no record (A3)', async () => {
    const jobId = await submit();
    await db().collection('screening_runs').deleteMany({});
    await gql(ctx, 'staff', `mutation ($input: ReviewJobInput!) { reviewJob(input: $input) { id state } }`, {
      input: { operationId: 'op-ovr-rec', jobId, decision: 'ACCEPT', overrideScreening: true }
    });
    await F.reviewJob(ctx, 'staff', jobId, 'ACCEPT', 'op-ovr-again');
    const records = (await gql(ctx, 'staff', `query ($jobId: ID!) { jobScreeningAcceptances(jobId: $jobId) { operationId overridden gateState screen { runId } kyc { checkId } } }`, { jobId }))
      .jobScreeningAcceptances;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ operationId: 'op-ovr-rec', overridden: true, gateState: 'NOT_RUN', screen: null, kyc: null });
  });

  it('a screen keeps no sequence text for a job that flags none, and the query is staff-only (A3)', async () => {
    const jobId = await submit();
    const run = (await db()
      .collection('screening_runs')
      .findOne({ jobId: new mongoose.Types.ObjectId(jobId) }))!;
    const query = `query ($runId: ID!) { screeningRunSequences(runId: $runId) { runId name sequence } }`;
    expect((await gql(ctx, 'staff', query, { runId: String(run._id) })).screeningRunSequences).toEqual([]);
    const refused = await gqlRaw(ctx, 'customer', query, { runId: String(run._id) });
    expect(refused.errors?.[0]?.message).toMatch(/permission|role|forbidden/i);
  });

  it('request-changes needs neither half', async () => {
    const jobId = await submit();
    const reviewed = await F.reviewJob(ctx, 'staff', jobId, 'REQUEST_EDITS', 'op-edits', 'Please revise the volumes.');
    expect(reviewed.state).toBe('CHANGES_REQUESTED');
  });
});
