import { BadRequestException, Injectable, NotFoundException, UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { AuthRolesGuard } from '../auth/auth.guard';
import { RequirePermission } from '../auth/permissions/permissions.decorator';
import { Permission } from '../auth/permissions/permission.enum';
import { JobScreeningService } from './job-screening.service';
import { CurrentUser } from '../auth/user.decorator';
import { User } from '../auth/user.interface';
import { JobService } from './job.service';
import { JobState } from './job.model';
import { kycCustomerEmail } from './job-kyc.util';
import { JobKyc } from './kyc-check.model';
import { JobAcceptanceScreening, JobScreeningFreshness, ScreeningRun } from './screening-run.model';
import { ScreeningRunService } from './screening-run.service';
import { ScreeningAcceptance } from './screening-acceptance.model';
import { ScreeningAcceptanceService } from './screening-acceptance.service';
import { ScreeningRunSequenceText } from './screening-run-sequence.model';
import { ScreeningRunSequenceService } from './screening-run-sequence.service';

/**
 * A job's screening history. Not a field on `Job`: `ownJobById` (customers) would reach it
 * unless every resolver redacted it. `jobs:view-all` (Administrator, Technician) is the whole
 * gate; there is no per-account switch. `jobAcceptanceScreening` returns a state and a message,
 * never a result.
 */
@Injectable()
@Resolver(() => ScreeningRun)
@UseGuards(AuthRolesGuard)
export class ScreeningRunResolver {
  constructor(
    private readonly runs: ScreeningRunService,
    private readonly jobScreeningService: JobScreeningService,
    private readonly jobService: JobService,
    private readonly acceptances: ScreeningAcceptanceService,
    private readonly sequenceTexts: ScreeningRunSequenceService
  ) {}

  @Query(() => [ScreeningRun], { description: "A job's biosecurity screening runs, newest first. Without the raw Aclid report and per-sequence details — read one run for those." })
  @RequirePermission(Permission.JobsViewAll)
  async jobScreeningRuns(@Args('jobId', { type: () => ID }) jobId: string): Promise<ScreeningRun[]> {
    return this.runs.findForJob(jobId);
  }

  @Query(() => ScreeningRun, { nullable: true, description: 'One screening run, including the raw Aclid report and per-sequence details.' })
  @RequirePermission(Permission.JobsViewAll)
  async screeningRun(@Args('id', { type: () => ID }) id: string): Promise<ScreeningRun | null> {
    return this.runs.findById(id);
  }

  @Query(() => [ScreeningRunSequenceText], { description: 'The text of every sequence one screening run sent, normalized as sent, in screened order. Runs from before this was kept return none.' })
  @RequirePermission(Permission.JobsViewAll)
  async screeningRunSequences(@Args('runId', { type: () => ID }) runId: string): Promise<ScreeningRunSequenceText[]> {
    return this.sequenceTexts.findForRun(runId);
  }

  @Query(() => [ScreeningAcceptance], { description: 'What a job was accepted on, one frozen record per acceptance, newest first. jobs:view-all.' })
  @RequirePermission(Permission.JobsViewAll)
  async jobScreeningAcceptances(@Args('jobId', { type: () => ID }) jobId: string): Promise<ScreeningAcceptance[]> {
    return this.acceptances.findForJob(jobId);
  }

  @Query(() => JobAcceptanceScreening, { description: 'Whether screening lets this job be accepted, and why not. State and message only, never results.' })
  @RequirePermission(Permission.JobsViewAll)
  async jobAcceptanceScreening(@Args('jobId', { type: () => ID }) jobId: string): Promise<JobAcceptanceScreening> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    return this.jobScreeningService.acceptanceScreening(job);
  }

  @Query(() => JobScreeningFreshness, { description: 'Whether flagged values changed since the newest completed screen. jobs:view-all.' })
  @RequirePermission(Permission.JobsViewAll)
  async jobScreeningFreshness(@Args('jobId', { type: () => ID }) jobId: string): Promise<JobScreeningFreshness> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    return this.jobScreeningService.screeningFreshness(job);
  }

  @Query(() => JobKyc, { description: "The customer's effective KYC: the newest check for the job owner's email, from any job. jobs:view-all." })
  @RequirePermission(Permission.JobsViewAll)
  async jobKyc(@Args('jobId', { type: () => ID }) jobId: string): Promise<JobKyc> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    return this.jobScreeningService.jobKyc(job);
  }

  @Mutation(() => JobKyc, { description: 'Run KYC (an Aclid customer check) for the job owner now. Never automatic. jobs:view-all.' })
  @RequirePermission(Permission.JobsViewAll)
  async runJobKyc(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<JobKyc> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    if (job.state === JobState.CREATING) throw new BadRequestException('Submit the job before running KYC.');
    if (!kycCustomerEmail(job)) throw new BadRequestException('This job has no customer email to run KYC against.');
    return this.jobScreeningService.runKyc(job, user?.name || user?.email || user?.preferred_username || null);
  }
}
