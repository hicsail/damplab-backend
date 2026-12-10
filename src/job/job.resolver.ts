import { ScreeningRunTrigger } from './screening-run.model';
import { UseGuards, Inject, forwardRef, Logger, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { Mutation, ResolveField, Resolver, Query, Args, Parent, ID, Int } from '@nestjs/graphql';
import { CreateJobInput, CreateJobPipe, CreateJobPreProcessed, JobAttachmentInput, JobAttachmentUpload, JobAttachmentUploadRequest, JobPipe } from './job.dto';
import { OwnJobsInput, AllJobsInput, OwnJobsResult, JobsResult, JobsForViewerInput, JobScope, JobClient } from './dto/jobs-query.dto';
import { CustomerVerificationSession } from './dto/customer-verification-session.dto';
import { AclidScreening, HomologyScreening, HomologyScreeningStatus, Job, JobAttachment, JobState, CustomerCategory } from './job.model';
import { normalizeMemberEmailList, jobMemberEmails, jobPrimaryEmail, isJobMember, isValidEmail } from './job-membership';
import { normalizeJobDescription } from './job-description';
import { normalizeClientEmail } from './client-email';
import { callerMayAccessJob } from './job-access';
import { JobService } from './job.service';
import { WorkflowService } from '../workflow/workflow.service';
import { Comment } from '../comment/comment.model';
import { CommentService } from '../comment/comment.service';
import { Workflow } from '../workflow/models/workflow.model';
import { WorkflowPipe } from '../workflow/workflow.pipe';
import { AuthRolesGuard } from '../auth/auth.guard';
import { Roles } from '../auth/roles/roles.decorator';
import { redactLegacyOverrideVersion } from './screening-override-redaction.util';
import { Role } from '../auth/roles/roles.enum';
import { RequirePermission } from '../auth/permissions/permissions.decorator';
import { hasPermission } from '../auth/permissions/permissions';
import { Permission } from '../auth/permissions/permission.enum';
import { User } from '../auth/user.interface';
import { CurrentUser } from '../auth/user.decorator';
import { SOW } from '../sow/sow.model';
import { SOWService } from '../sow/sow.service';
import { JobAttachmentsService } from './job-attachments.service';
import { reopenTarget } from './job-reopen';
import { WorkflowNodeService } from '../workflow/services/node.service';
import { JobFeedStatus } from './job-feed-status.model';
import { ActivityService } from '../activity/activity.service';
import { ActivityEventType } from '../activity/activity-event.model';
import { AUTO_SCREENING_ENABLED, JobScreeningService } from './job-screening.service';
import { AddWorkflowInput, AddWorkflowInputFull, AddWorkflowInputPipe } from '../workflow/dtos/add-workflow.input';
import { JobVersion, JobVersionAuthorRole } from '../job-version/job-version.model';
import { jobVersionAuthorOrg } from '../job-version/author-org';
import { JobVersionService } from '../job-version/job-version.service';
import { SaveJobWorkflowsInput } from '../job-version/job-version.dto';
import { assertJobContractWritable } from './job-editing';
import { assertMaySubmitEquipmentUse } from './equipment-use-gate';
import { assertParameterAnswersValid } from './parameter-answer-gate';
import { ClientAccount, KeycloakService } from '../keycloak/keycloak.service';
import { CancelJobInput, RejectJobReviewInput, RequestJobEditAccessInput, JobReviewDecision, RespondToJobReviewInput, ReviewJobInput, WithdrawJobInput } from './dto/review-job.input';
import { JobReviewService } from './job-review.service';
import { NotificationDispatchService } from '../notification/notification-dispatch.service';
import { AclidService } from '../aclid/aclid.service';
import { redactJobBiosecurity } from './biosecurity-view';

@Resolver(() => Job)
@UseGuards(AuthRolesGuard)
export class JobResolver {
  private readonly logger = new Logger(JobResolver.name);

  /**
   * Rebuild SOW line items from all workflows on the job (ordered nodes).
   * Keeps invoice / SOW in sync when workflows are added (e.g. addWorkflowToJob) or repriced.
   */
  /**
   * SOW line items for every node on the job's workflows, in workflow order.
   *
   * `existingServices` lets the sync path keep whatever staff have edited on a line
   * that is still there. Creation passes nothing, because there is no prior
   * document to preserve — and the positional match below is fragile enough that
   * it should never be handed an array it was not built from.
   *
   * `formData` always travels with the line: service cost is recomputed downstream
   * from the service record plus this data, and the run-count multiplier lives
   * inside it.
   */
  /**
   * Records the job's billing figures as of now, so a later spec change is
   * detectable as "no longer the thing that was accepted".
   *
   * Read from the job's own workflows rather than from a SOW: acceptance
   * routinely happens before a SOW exists at all — that is the point of gating
   * the send on it — so there is nothing on the document side to read yet.
   */
  private async stampAcceptance(job: Job, user: User): Promise<void> {
    const fingerprint = await this.sowService.jobBillingFingerprint(job);
    await this.jobService.recordAcceptance(String((job as any)._id), fingerprint, user.sub);
  }

  /**
   * The one gate on changing what a job agrees to.
   *
   * Exactly one party may write at a time: the lab while it holds an
   * uncommitted job, the customer while the job is with them and they have been
   * asked for edits, nobody once the spec is accepted. To edit past either
   * boundary, staff withdraw first — see withdrawJobFromCustomer and
   * withdrawJobAcceptance.
   */
  private assertContractWritable(job: Job, user: User): void {
    assertJobContractWritable(job, {
      isStaff: (user.realm_access?.roles ?? []).includes(Role.DamplabStaff),
      isOwner: isJobMember(job, user)
    });
  }

  private static readonly REVIEW_NOTIFICATION_TITLES: Record<JobReviewDecision, string> = {
    [JobReviewDecision.ACCEPT]: 'Your job was accepted',
    [JobReviewDecision.REQUEST_CLARIFICATION]: 'The DAMP Lab has a question about your job',
    [JobReviewDecision.REQUEST_EDITS]: 'The DAMP Lab asked for changes to your job',
    [JobReviewDecision.REQUEST_APPROVAL]: 'The DAMP Lab asked you to approve changes to your job'
  };

  constructor(
    private readonly jobService: JobService,
    private readonly workflowService: WorkflowService,
    private readonly workflowNodeService: WorkflowNodeService,
    private readonly activityService: ActivityService,
    @Inject(forwardRef(() => CommentService))
    private readonly commentService: CommentService,
    @Inject(forwardRef(() => SOWService))
    private readonly sowService: SOWService,
    private readonly jobAttachmentsService: JobAttachmentsService,
    private readonly jobVersionService: JobVersionService,
    private readonly jobReviewService: JobReviewService,
    private readonly keycloakService: KeycloakService,
    private readonly notificationDispatch: NotificationDispatchService,
    private readonly jobScreeningService: JobScreeningService,
    private readonly aclidService: AclidService
  ) {}

  /**
   * Which side of the conversation a caller writes as. Staff editing their own
   * job still write as STAFF — the baseline rule is about the two sides of the
   * review, not about identity.
   */
  private authorRoleFor(user: User): JobVersionAuthorRole {
    return (user.realm_access?.roles ?? []).includes(Role.DamplabStaff) ? JobVersionAuthorRole.STAFF : JobVersionAuthorRole.CUSTOMER;
  }

  /**
   * The author stamp for a version this request is about to write, resolved from
   * the token while it is still in scope. See `jobVersionAuthorOrg` for why the
   * org cannot be worked out later.
   */
  private versionAuthor(user: User, job?: Pick<Job, 'institute'> | null): { role: JobVersionAuthorRole; sub: string; name: string; org: string } {
    const role = this.authorRoleFor(user);
    return {
      role,
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? '',
      org: jobVersionAuthorOrg({ authorRole: role, claims: user.realm_access?.roles ?? [], institute: job?.institute })
    };
  }

  /**
   * How a state transition reads in the version history. Only the transitions
   * that are part of the customer/staff conversation get an entry — the internal
   * lab pipeline (QUEUED → IN_PROGRESS → COMPLETE) is already tracked per node
   * and would just add noise to a list about document revisions.
   */
  /** A state as staff read it, for messages. */
  private static readonly STATE_LABELS: Record<JobState, string> = {
    [JobState.CREATING]: 'Creating',
    [JobState.SUBMITTED]: 'Submitted',
    [JobState.CHANGES_REQUESTED]: 'Changes requested',
    [JobState.ACCEPTED]: 'Accepted',
    [JobState.WAITING_FOR_SOW]: 'Waiting for SOW',
    [JobState.QUEUED]: 'Queued',
    [JobState.IN_PROGRESS]: 'In progress',
    [JobState.COMPLETE]: 'Complete',
    [JobState.REJECTED]: 'Rejected',
    [JobState.CLOSED]: 'Closed',
    [JobState.CANCELLED]: 'Cancelled'
  };

  private static readonly STATE_EVENT_NOTES: Partial<Record<JobState, string>> = {
    [JobState.CHANGES_REQUESTED]: 'Changes requested',
    [JobState.SUBMITTED]: 'Submitted',
    [JobState.ACCEPTED]: 'Accepted',
    [JobState.REJECTED]: 'Rejected',
    [JobState.CLOSED]: 'Closed'
  };

  /**
   * The six mutations still carrying `@Roles(Role.DamplabStaff)` below —
   * `addWorkflowToJob`, `changeJobCustomerCategory`, `createSowForJob`,
   * `reviewJob`, `withdrawJobFromCustomer`, `withdrawJobAcceptance` — are contract
   * and pricing acts, not view acts, and stay Administrator-only. Reading a job is
   * `jobs:view-all`, which technicians hold; changing what a job costs or what it
   * commits the lab to is not covered by that, and the 2b widening table does not
   * list them. Widening them is a separate decision.
   */
  @Query(() => [Job])
  @RequirePermission(Permission.JobsViewAll)
  async jobs(): Promise<Job[]> {
    return this.jobService.findAll();
  }

  @Query(() => OwnJobsResult, {
    description: 'Paginated, filterable list of jobs for the current user (My Jobs).'
  })
  async ownJobs(@Args('input', { type: () => OwnJobsInput, nullable: true }) input: OwnJobsInput | null, @CurrentUser() user: User): Promise<OwnJobsResult> {
    return this.jobService.findOwnJobsPaginated(user.sub, user.email, input ?? {});
  }

  @Query(() => JobsResult, {
    deprecationReason: 'Use jobsForViewer, which serves both tiers and enforces scope server-side. Kept because API_KEY_PERMISSIONS includes jobs:view-all and external integrations may call it.',
    description: 'Every job, paginated and filterable. Requires jobs:view-all; the baseline reaches ownJobs instead.'
  })
  @RequirePermission(Permission.JobsViewAll)
  async allJobs(@Args('input', { type: () => AllJobsInput, nullable: true }) input: AllJobsInput | null): Promise<JobsResult> {
    return this.jobService.findAllJobsPaginated(input ?? {});
  }

  /**
   * The merged jobs page: one query for what `/my_jobs` and `/dashboard` used to
   * split between them.
   *
   * Open to the **baseline** (`jobs:view`), because scope is enforced here rather
   * than by the route. A caller without `jobs:view-all` is silently forced to
   * their own jobs and their `createdBySub` / `assigneeId` filters are dropped —
   * silently, and not with an error, because sending `scope: ALL` is what the page
   * does by default and a client should get their jobs rather than a failure.
   *
   * That is the security-relevant half of the merge. Everything else is deletion.
   */
  @Query(() => JobsResult, { description: "Jobs the caller may see. Scope is enforced server-side: without jobs:view-all it is forced to the caller's own jobs whatever is asked for." })
  @RequirePermission(Permission.JobsView)
  async jobsForViewer(@Args('input', { type: () => JobsForViewerInput, nullable: true }) input: JobsForViewerInput | null, @CurrentUser() user: User): Promise<JobsResult> {
    const requested = input ?? {};
    const seesEveryJob = hasPermission(user, Permission.JobsViewAll);

    const scope = seesEveryJob ? requested.scope ?? JobScope.ALL : JobScope.CREATED_BY_ME;

    return this.jobService.findJobsForViewer(requested, {
      scope,
      viewerSub: user.sub,
      // Their own sub finds what they submitted; their email finds what staff
      // submitted for them. Without the second the merged page shows a client
      // nothing of the jobs a staff member entered on their behalf.
      viewerEmail: user.email,
      createdBySub: seesEveryJob ? requested.createdBySub : undefined,
      createdByClient: seesEveryJob ? requested.createdByClient : undefined,
      assigneeId: seesEveryJob ? requested.assigneeId : undefined,
      includeSubmittedBy: seesEveryJob
    });
  }

  /** The distinct clients who have submitted a job — the merged page's client filter. */
  @Query(() => [JobClient], { description: 'Distinct submitters, for the jobs page client filter. Requires jobs:view-all.' })
  @RequirePermission(Permission.JobsViewAll)
  async jobClients(): Promise<JobClient[]> {
    return this.jobService.findDistinctJobClients();
  }

  @Query(() => Job, { nullable: true })
  @RequirePermission(Permission.JobsViewAll)
  async jobByName(@Args('name') name: string): Promise<Job | null> {
    return this.jobService.findByName(name);
  }

  @Query(() => Job, { nullable: true })
  @RequirePermission(Permission.JobsViewAll)
  async jobById(@Args('id', { type: () => ID }) id: string): Promise<Job | null> {
    return this.jobService.findById(id);
  }

  @Query(() => Job, { nullable: true })
  async ownJobById(@Args('id', { type: () => ID }) id: string, @CurrentUser() user: User): Promise<Job | null> {
    const job = await this.jobService.findById(id);
    if (!job || !isJobMember(job, user)) return null;
    const claimed = await this.jobService.claimSubIfPrimary(job, user);
    return redactJobBiosecurity(claimed, hasPermission(user, Permission.JobsViewAll) ? 'customer' : 'hidden');
  }

  @Query(() => Job)
  @RequirePermission(Permission.JobsViewAll)
  async jobByWorkflowId(@Args('workflow', { type: () => ID }, WorkflowPipe) workflow: Workflow): Promise<Job | null> {
    return this.jobService.findByWorkflow(workflow);
  }

  @Query(() => JobFeedStatus, {
    description: 'Global unseen/submitted jobs feed status for the Home Jobs button badge. Requires jobs:view-all.'
  })
  @RequirePermission(Permission.JobsViewAll)
  async jobsFeedStatus(): Promise<JobFeedStatus> {
    return this.jobService.getJobsFeedStatus();
  }

  @Mutation(() => JobFeedStatus, {
    description: 'Marks the shared jobs feed as viewed by setting the global viewed timestamp. Requires jobs:view-all.'
  })
  @RequirePermission(Permission.JobsViewAll)
  async markJobsFeedViewed(): Promise<JobFeedStatus> {
    return this.jobService.markJobsFeedViewed();
  }

  @Mutation(() => Job)
  async createJob(@Args('createJobInput', { type: () => CreateJobInput }, CreateJobPipe) createJobInput: CreateJobPreProcessed, @CurrentUser() user: User): Promise<Job> {
    // F2: submitting on someone's behalf is a staff act. The UI hides the form;
    // this is its server-side twin, checked before anything is written.
    const clientEmail = createJobInput.clientEmail;
    if (clientEmail && !hasPermission(user, Permission.JobSubmitForClient)) {
      throw new ForbiddenException('Only staff can submit a job on behalf of a client.');
    }
    const memberEmails = normalizeMemberEmailList(createJobInput.memberEmails, clientEmail ?? user.email);
    // Server-side twin of the palette hiding equipment-use operations from
    // plain clients. Checked before anything is written.
    assertMaySubmitEquipmentUse(user, createJobInput.workflows);
    // Retired operations are hidden from the palette only. A job that already
    // contains one — a chatbot draft, a loaded file — still submits.
    // A number must obey its parameter's validation and "Other" needs its text —
    // for every caller, staff included. This is the new-submission half of the
    // rule; nothing already submitted is re-validated.
    assertParameterAnswersValid(createJobInput.workflows);
    // Not derived from the token alone. Pricing lives on Keycloak groups, and a
    // group reaches a token only when the realm's client carries a Group
    // Membership mapper — so a customer correctly placed in
    // `external-customer-academic` could submit with no pricing claim at all and
    // have every document silently billed at the fallback price. The resolver
    // reads the token first and falls back to the Admin API, which is what makes
    // group membership actually decide the price, as the access matrix says it
    // does.
    // B28 + F3: a job staff submit for a client is the client's. One exact-email
    // lookup gives their account (the job's sub/username) and their pricing
    // category; the staff member is recorded in submittedBy and owns nothing.
    const clientAccount: ClientAccount | null = clientEmail ? await this.keycloakService.resolveClientAccountByEmail(clientEmail) : null;
    const customerCategory: CustomerCategory | undefined = clientAccount ? clientAccount.customerCategory : await this.keycloakService.resolveCustomerCategoryForUser(user);
    const owner = clientEmail
      ? { sub: clientAccount?.sub, email: clientEmail, username: clientAccount?.username, submittedBy: { sub: user.sub, email: user.email, name: user.preferred_username ?? user.email } }
      : { sub: user.sub, email: user.email, username: user.preferred_username };
    const created = await this.jobService.create({
      ...createJobInput,
      ...owner,
      memberEmails,
      // Staff name a client by email alone; the name is the account's, when
      // there is one. The customer checkout still sends the customer's own.
      clientDisplayName: (createJobInput as any)?.clientDisplayName || clientAccount?.name,
      customerCategory
    });
    // v1 is the submission itself, so the first technician edit has something to
    // diff against.
    const submissionAuthor = this.versionAuthor(user, created);
    await this.jobVersionService.appendVersion(created, await this.jobVersionService.snapshotLiveWorkflows(created), {
      authorRole: submissionAuthor.role,
      createdBy: submissionAuthor.sub,
      createdByName: submissionAuthor.name,
      createdByOrg: submissionAuthor.org,
      note: 'Original submission',
      bumpMajor: true,
      visibleToCustomer: true
    });

    await this.activityService.createEvent({
      type: ActivityEventType.JOB_SUBMITTED,
      message: `Job "${created.name}" was submitted`,
      actorDisplayName: user.preferred_username ?? user.email ?? undefined,
      jobId: String(created._id),
      jobVersionNumber: 1
    });

    this.notificationDispatch.dispatch({
      eventType: 'JOB_SUBMITTED',
      title: 'New job submitted',
      message: `Job "${created.name}" was submitted`,
      jobId: String(created._id),
      actorSub: user.sub,
      actorDisplayName: user.preferred_username ?? user.email ?? undefined
    });

    // Deliberately not awaited: SecureDNA is a third party, and a slow or down
    // synthclient must not be able to hang a customer's checkout. A no-op while
    // AUTO_SCREENING_ENABLED is off: a new job has no run until staff press Screen.
    this.jobScreeningService.screenJobInBackground(String(created._id), user.sub);

    return created;
  }

  /**
   * Staff-only. Screen an existing job again and wait for the verdict so the
   * Biosecurity card can show it without a second refresh. Submission still
   * screens nothing on its own; this is staff's **Screen**. A job still being
   * created is refused: it has not been submitted.
   *
   * The wait is bounded: each provider caps its own call (Aclid at
   * ACLID_POLL_TIMEOUT_MS for the create and every poll together, SecureDNA at
   * its own request timeout), and an Aclid screen that outruns its budget is
   * recorded In Progress rather than waited on. Staff get an answer, or a
   * bounded "still running", not an open-ended hold on the connection.
   */
  @Mutation(() => Job, { description: 'Staff-only. Re-run SecureDNA homology screening on a job and return the recorded verdict.' })
  @RequirePermission(Permission.JobsViewAll)
  async rerunJobHomologyScreening(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    if (job.state === JobState.CREATING) throw new BadRequestException('Submit the job before screening it.');
    await this.jobScreeningService.screenJob(jobId, user.sub, { trigger: ScreeningRunTrigger.RERUN, triggeredBy: user.name || user.email || user.preferred_username || null });
    return (await this.jobService.findById(jobId)) ?? job;
  }

  /**
   * The job behind a customer KYC act, or the refusal. 404 before Forbidden:
   * the caller is on their own job page, so "not found" is the honest answer
   * to a stale id, and "forbidden" the honest answer to someone else's.
   *
   * Both callers (the start and the refresh) are gated on `jobs:view-all`, so
   * the membership check below always passes for them. It stays as belt and
   * braces: scope is still enforced here if a gate is ever loosened.
   */
  private async jobForVerificationAccess(jobId: string, user: User): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    if (!callerMayAccessJob(job, user, hasPermission(user, Permission.JobsViewAll))) {
      throw new ForbiddenException('You do not have permission to access this job');
    }
    return job;
  }

  private async jobForCustomerVerification(jobId: string, user: User): Promise<{ job: Job; screening: AclidScreening; screenId: string }> {
    return this.ensureAclidScreen(await this.jobForVerificationAccess(jobId, user), user);
  }

  /**
   * A verification URL needs the job's Aclid screen. While AUTO_SCREENING_ENABLED is off (it is),
   * staff's Screen is what creates one, so a job without a screen is refused here: this never
   * spends Aclid calls or writes a screening run. Were automatic screening on, a job that still
   * has no screen would be screened once, now, and the id used if Aclid stored one.
   */
  private async ensureAclidScreen(job: Job, user: User): Promise<{ job: Job; screening: AclidScreening; screenId: string }> {
    if (job.aclidScreening?.screenId) {
      return { job, screening: job.aclidScreening, screenId: job.aclidScreening.screenId };
    }
    if (!AUTO_SCREENING_ENABLED || !this.aclidService.isConfigured?.()) {
      throw new BadRequestException('No Aclid screen on this job');
    }
    await this.jobScreeningService.screenJob(String((job as { _id?: unknown })._id), user.sub ?? '');
    const refreshed = await this.jobService.findById(String((job as { _id?: unknown })._id));
    const screening = refreshed?.aclidScreening;
    if (!refreshed || !screening?.screenId) {
      throw new BadRequestException(screening?.detail || 'No Aclid screen on this job');
    }
    return { job: refreshed, screening, screenId: screening.screenId };
  }

  /**
   * Mint Aclid's hosted verification page for this job's screen. The verification itself is
   * Aclid's flow; what is ours is the screen id and where to send the customer afterwards.
   * KYC is what creates Aclid customer records, and never from here.
   */
  @Mutation(() => CustomerVerificationSession, {
    description: "Staff-only (jobs:view-all). Mint an Aclid hosted-KYC session for this job's screen, for staff's Copy verification link."
  })
  @RequirePermission(Permission.JobsViewAll)
  async startJobCustomerVerification(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<CustomerVerificationSession> {
    const { screenId } = await this.jobForCustomerVerification(jobId, user);
    const redirectUrl = `${process.env.APP_BASE_URL?.replace(/\/+$/, '') || ''}/client_view/${jobId}`;
    const url = await this.aclidService.createVerificationUrl({ screenId, redirectUrl });
    return { url };
  }

  /**
   * Re-read the job's Aclid screen and rewrite what KYC can change on it. The
   * customer lands back on the job page after verifying, and Aclid's decision
   * has moved without anything on our side having been told; this is that
   * "anything".
   *
   * A read, not a re-screen: the screen id, the sequences behind it and the
   * SecureDNA leg are all left exactly as they were. Re-running the screen is
   * `rerunJobHomologyScreening`, which is staff-only.
   */
  @Mutation(() => Job, {
    description: "Re-read this job's Aclid screen and the customer's in-progress or needs-review KYC check. Never screens and never posts a customer. Staff-only."
  })
  @RequirePermission(Permission.JobsViewAll)
  async refreshJobAclidScreening(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<Job> {
    const job = await this.jobForVerificationAccess(jobId, user);
    // The customer's KYC check re-reads on its own: a review resolved at Aclid clears without a new check.
    let kycRefreshed = false;
    let kycError: string | null = null;
    try {
      kycRefreshed = await this.jobScreeningService.refreshKyc(job);
    } catch (error) {
      // The read failed and the failure could not be stored: the screen half may still refresh.
      kycError = error instanceof Error ? error.message : String(error);
    }
    const existing = job.aclidScreening;
    const screenId = existing?.screenId;
    if (!existing || !screenId) {
      if (kycRefreshed) return job;
      throw new BadRequestException(kycError ?? 'Nothing to refresh on this job');
    }
    const screen = await this.aclidService.getScreen(screenId);
    // The verdict is taken with the screen's per-sequence details in hand: Aclid leaves the
    // top-level status empty on a controlled screen. A succeeded screen whose results could not
    // be read has no verdict yet, so it reads In Progress and a later refresh settles it.
    const verdict = await this.jobScreeningService.readAclidVerdict(screen);
    const homologyStatus = verdict.unread ? HomologyScreeningStatus.IN_PROGRESS : verdict.homologyStatus;
    const verificationCompletedAt = screen.verificationCompletedAt ? new Date(screen.verificationCompletedAt) : null;
    const updated = await this.jobService.setAclidScreening(jobId, {
      ...existing,
      homologyStatus,
      regulatoryStatus: verdict.regulatoryStatus,
      verificationStatus: screen.verificationStatus,
      decisionStatus: screen.decisionStatus,
      verificationCompletedAt: verificationCompletedAt && !Number.isNaN(verificationCompletedAt.getTime()) ? verificationCompletedAt : null,
      // Same wording the screening run writes: a verdict clears the line, no
      // verdict names what Aclid did say.
      detail: verdict.unread ? verdict.detail : homologyStatus === HomologyScreeningStatus.UNAVAILABLE ? `Aclid screen ${screen.status} without a regulatory status` : null
    });

    // The run that sent this screen catches up too (biosecurity-update): verdict, raw report, details.
    // After the customer's own row. The verdict write is awaited so the gate and the card read it
    // right after the click; only the details call (up to 30 s) runs in the background. It never
    // rejects; the catch is belt and braces.
    await this.jobScreeningService.recordAclidRefresh(screen, verdict).catch((err) => this.logger.error(`Aclid refresh run write failed for jobId=${jobId}`, err instanceof Error ? err.stack : err));

    // The Homology row is a stored rollup, and SecureDNA's leg cannot be read
    // back out of it. So this is one-directional: a screen that had no verdict
    // at run time (and got a SecureDNA backup Passed) and now reads
    // `controlled` fails the row here; a later Aclid grant never lifts it,
    // because a FAILED row may be SecureDNA's, which this refresh knows nothing
    // about. Anything other than a new FAILED leaves the row exactly as it was.
    if (homologyStatus !== HomologyScreeningStatus.FAILED) {
      return updated ?? job;
    }
    const rollup = job.homologyScreening;
    const failed = await this.jobService.setHomologyScreening(jobId, {
      status: HomologyScreeningStatus.FAILED,
      startedAt: rollup?.startedAt ?? existing.startedAt,
      completedAt: new Date(),
      batchId: rollup?.batchId ?? null,
      sequenceCount: rollup?.sequenceCount ?? existing.sequenceCount,
      detail: `Aclid now reports controlled${rollup?.detail ? ` (was: ${rollup.detail})` : ''}`
    });
    return failed ?? updated ?? job;
  }

  @Mutation(() => Job, {
    description:
      'Staff-only. Archive a job: hides it from the default jobs dashboard and the live lab boards while retaining everything. Permitted even when the job is IN_PROGRESS — the caller is expected to have confirmed — and the state at archive time is recorded.'
  })
  @RequirePermission(Permission.JobsViewAll)
  async archiveJob(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<Job> {
    const actor = user?.email || user?.preferred_username || 'unknown';
    const updated = await this.jobService.setArchived(jobId, true, actor);
    if (!updated) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    await this.activityService.createEvent({
      type: ActivityEventType.JOB_ARCHIVED,
      jobId,
      actorDisplayName: actor,
      message: `Job "${updated.name}" archived (state at archive: ${JobState[updated.archivedFromState ?? updated.state]})`
    });
    return updated;
  }

  @Mutation(() => Job, {
    description: 'Staff-only. Restore an archived job, putting it back in the dashboard and on the live boards. Its lifecycle state was never changed, so it returns exactly where it left off.'
  })
  @RequirePermission(Permission.JobsViewAll)
  async unarchiveJob(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<Job> {
    const actor = user?.email || user?.preferred_username || 'unknown';
    const updated = await this.jobService.setArchived(jobId, false, actor);
    if (!updated) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    await this.activityService.createEvent({
      type: ActivityEventType.JOB_UNARCHIVED,
      jobId,
      actorDisplayName: actor,
      message: `Job "${updated.name}" restored from archive`
    });
    return updated;
  }

  @Mutation(() => Job, {
    description: 'Staff-only. Add a new workflow (service(s) + parameters) to an existing job.'
  })
  @Roles(Role.DamplabStaff)
  async addWorkflowToJob(
    @Args('jobId', { type: () => ID }) jobId: string,
    @Args('workflow', { type: () => AddWorkflowInput }, AddWorkflowInputPipe) workflow: AddWorkflowInputFull,
    @CurrentUser() user: User
  ): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    // Adding a tree changes what the job agrees to, so it goes through the same
    // gate as editing one.
    this.assertContractWritable(job, user);

    const updated = await this.jobService.addWorkflow(jobId, workflow);
    if (!updated) {
      throw new Error('Unable to update job with new workflow');
    }

    await this.sowService.syncServicesFromJobWorkflows(jobId);

    await this.activityService.createEvent({
      type: ActivityEventType.JOB_UPDATED,
      message: `Added workflow "${workflow?.name ?? 'Workflow'}" to job "${job.name}"`,
      actorDisplayName: user.preferred_username ?? user.email ?? undefined,
      jobId: String(job._id)
    });

    return updated;
  }

  /**
   * Staff-only. The customer used to be permitted here on the grounds that it is
   * "their" category, but the blast radius is not job-local: it rewrites their
   * Keycloak pricing group, every job under the account, and every SOW billing
   * core — i.e. a customer could reprice their own work.
   */
  @Mutation(() => Job, {
    description:
      "Staff-only. Change pricing category for a job's client: updates their Keycloak pricing group, every job under that account, and reprices SOW billing cores (documents stay stale until staff refresh)."
  })
  @Roles(Role.DamplabStaff)
  async changeJobCustomerCategory(@Args('jobId', { type: () => ID }) jobId: string, @Args('customerCategory', { type: () => CustomerCategory }) customerCategory: CustomerCategory): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }

    // `job.sub` is the client's (B28/B31); on a job whose client has no account yet only this job is updated.
    // Account-wide: Keycloak group first (staff path / when Admin API is available), then all jobs for this sub.
    if (job.sub && this.keycloakService.isConfigured()) {
      try {
        await this.keycloakService.setUserCustomerCategory(job.sub, customerCategory);
      } catch (err) {
        this.logger.error(`Failed to update Keycloak pricing category for sub=${job.sub}`, err instanceof Error ? err.stack : err);
        throw new BadRequestException('Could not update the customer pricing category in Keycloak. Job categories were not changed.');
      }
    } else if (job.sub && !this.keycloakService.isConfigured()) {
      this.logger.warn(`Keycloak Admin API not configured; updating job categories for sub=${job.sub} without Keycloak sync`);
    }

    // The accepted fingerprint includes the category, so without a restamp every
    // accepted job here would fail the send gate's acceptance check for good:
    // Recalculate-and-save fixes the document, and nothing short of
    // re-accepting moved this. Only jobs whose figures still matched what was
    // accepted are carried over — a lock that was already there is about
    // something else and must survive the category change.
    const before = job.sub ? await this.jobService.findBySub(job.sub) : [job];
    const stillAsAccepted = new Set<string>();
    for (const j of before) {
      const accepted = (j as any).acceptedBillingFingerprint;
      if (accepted && (await this.sowService.jobBillingFingerprint(j)) === accepted) stillAsAccepted.add(String(j._id));
    }

    let updatedJobs: Job[];
    if (job.sub) {
      updatedJobs = await this.jobService.updateCustomerCategoryForSub(job.sub, customerCategory);
    } else {
      const single = await this.jobService.updateCustomerCategory(jobId, customerCategory);
      updatedJobs = single ? [single] : [];
    }

    // Each job stands alone. The categories above are already written, so one
    // SOW that cannot reprice — an old document billing a service since deleted
    // from the catalog, say — must not abandon every job after it, including
    // the one staff are working on. That SOW keeps its old figures and is
    // reported here; its own Recalculate will surface the same error.
    for (const j of updatedJobs) {
      try {
        await this.sowService.syncServicesFromJobWorkflows(String(j._id));
      } catch (err) {
        this.logger.warn(`Pricing category change: could not reprice the SOW for job ${String(j._id)}: ${err instanceof Error ? err.message : String(err)}`);
      }
      // Independent of the sync: the fingerprint is read off the job's own
      // workflows and category, not off the SOW.
      if (stillAsAccepted.has(String(j._id))) {
        await this.jobService.setAcceptedBillingFingerprint(String(j._id), await this.sowService.jobBillingFingerprint(j));
      }
    }

    const updatedJob = updatedJobs.find((j) => String(j._id) === String(jobId)) ?? (await this.jobService.findById(jobId));
    return updatedJob ?? job;
  }

  @Mutation(() => SOW, {
    description: "Staff-only. Create the first Statement of Work for a job, built from the job's workflows. Returns the existing SOW if the job already has one."
  })
  @Roles(Role.DamplabStaff)
  async createSowForJob(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User): Promise<SOW> {
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }

    const services = await this.sowService.collectSowServiceInputs(job);
    const createdBy = user.email || user.preferred_username || 'unknown';

    return this.sowService.createForJob(jobId, services, createdBy);
  }

  @Mutation(() => [JobAttachmentUpload], {
    description: 'Create presigned S3 URLs to upload one or more attachments for a job owned by the current user.'
  })
  async createJobAttachmentUploadUrls(
    @Args('jobId', { type: () => ID }) jobId: string,
    @Args('files', { type: () => [JobAttachmentUploadRequest] }) files: JobAttachmentUploadRequest[],
    @CurrentUser() user: User
  ): Promise<JobAttachmentUpload[]> {
    this.logger.log(`createJobAttachmentUploadUrls called for jobId=${jobId} with ${files.length} file(s)`);
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new Error('Job not found');
    }
    const roles = user.realm_access?.roles ?? [];
    const isOwner = isJobMember(job, user);
    const isStaff = roles.includes(Role.DamplabStaff);
    if (!isOwner && !isStaff) {
      throw new Error('You do not have permission to modify this job');
    }

    const uploads = await Promise.all(
      files.map((file) =>
        this.jobAttachmentsService.createPresignedUpload({
          jobId,
          filename: file.filename,
          contentType: file.contentType,
          size: file.size
        })
      )
    );

    return uploads;
  }

  @Mutation(() => Job, {
    description: 'Record uploaded attachments for a job so they appear in tracking views.'
  })
  async addJobAttachments(
    @Args('jobId', { type: () => ID }) jobId: string,
    @Args('attachments', { type: () => [JobAttachmentInput] }) attachments: JobAttachmentInput[],
    @CurrentUser() user: User
  ): Promise<Job> {
    this.logger.log(`addJobAttachments called for jobId=${jobId} with ${attachments.length} attachment(s)`);
    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new Error('Job not found');
    }
    const roles = user.realm_access?.roles ?? [];
    const isOwner = isJobMember(job, user);
    const isStaff = roles.includes(Role.DamplabStaff);
    if (!isOwner && !isStaff) {
      throw new Error('You do not have permission to modify this job');
    }

    const mapped: JobAttachment[] = attachments.map((a) => ({
      filename: a.filename,
      key: a.key,
      contentType: a.contentType,
      size: a.size,
      uploadedAt: new Date()
    }));

    const updated = await this.jobService.addAttachments(jobId, mapped);
    if (!updated) {
      throw new Error('Unable to update job attachments');
    }
    return updated;
  }

  /** Members and damplab-staff manage the member list, in any job state (B9). */
  private async jobForMemberManagement(jobId: string, user: User): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    const isStaff = (user.realm_access?.roles ?? []).includes(Role.DamplabStaff);
    if (!isStaff && !isJobMember(job, user)) throw new ForbiddenException('You do not have permission to change who is on this job');
    // B29: the primary client acting on their job claims its account id if unset.
    return this.jobService.claimSubIfPrimary(job, user);
  }

  @Mutation(() => Job, { description: "Add a person (by email) with the same access as the job's primary client. Idempotent. Open to the job's members and damplab-staff." })
  @RequirePermission(Permission.JobsView)
  async addJobMember(@Args('jobId', { type: () => ID }) jobId: string, @Args('email') email: string, @CurrentUser() user: User): Promise<Job> {
    const job = await this.jobForMemberManagement(jobId, user);
    const normalized = normalizeClientEmail(email);
    if (!normalized || !isValidEmail(normalized)) throw new BadRequestException('Enter a valid email address.');
    if (normalized === jobPrimaryEmail(job) || jobMemberEmails(job).includes(normalized)) return job;
    const updated = await this.jobService.addMember(jobId, normalized);
    if (!updated) throw new NotFoundException(`Job with ID ${jobId} not found`);
    const actor = user.preferred_username ?? user.email ?? undefined;
    await this.activityService.createEvent({ type: ActivityEventType.JOB_UPDATED, message: `${actor ?? 'Someone'} added ${normalized} to job "${job.name}"`, actorDisplayName: actor, jobId });
    return updated;
  }

  @Mutation(() => Job, { description: "Remove a member from the job. The primary client can't be removed. Open to the job's members (including removing themselves) and damplab-staff." })
  @RequirePermission(Permission.JobsView)
  async removeJobMember(@Args('jobId', { type: () => ID }) jobId: string, @Args('email') email: string, @CurrentUser() user: User): Promise<Job> {
    const job = await this.jobForMemberManagement(jobId, user);
    const normalized = normalizeClientEmail(email);
    if (normalized && normalized === jobPrimaryEmail(job)) throw new BadRequestException("The primary client can't be removed");
    if (!normalized || !jobMemberEmails(job).includes(normalized)) return job;
    const updated = await this.jobService.removeMember(jobId, normalized);
    if (!updated) throw new NotFoundException(`Job with ID ${jobId} not found`);
    const actor = user.preferred_username ?? user.email ?? undefined;
    await this.activityService.createEvent({ type: ActivityEventType.JOB_UPDATED, message: `${actor ?? 'Someone'} removed ${normalized} from job "${job.name}"`, actorDisplayName: actor, jobId });
    return updated;
  }

  @Mutation(() => Job, { description: 'Set or clear the job description (trimmed, at most 500 characters). Any job state; creates no job version. Open to members and jobs:view-all.' })
  @RequirePermission(Permission.JobsView)
  async setJobDescription(
    @Args('jobId', { type: () => ID }) jobId: string,
    @CurrentUser() user: User,
    @Args('description', { type: () => String, nullable: true }) description?: string | null
  ): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    if (!hasPermission(user, Permission.JobsViewAll) && !isJobMember(job, user)) throw new ForbiddenException('You do not have permission to change this job');
    await this.jobService.claimSubIfPrimary(job, user);
    const updated = await this.jobService.setDescription(jobId, normalizeJobDescription(description));
    if (!updated) throw new NotFoundException(`Job with ID ${jobId} not found`);
    return updated;
  }

  /**
   * The two transitions that are not a review decision: submitting a job at
   * checkout, and closing one out when the work and the billing are done.
   *
   * Everything else — accepting, requesting changes, handing the job back — goes
   * through reviewJob / respondToJobReview / the withdraw mutations, which write
   * the state, the requested action and the history together and are retry-safe.
   * This used to accept any state, which is how a caller could move a job into
   * ACCEPTED without stamping what was accepted.
   */
  @Mutation(() => Job, { description: 'Submit a job for review, or close a finished one. Other transitions go through reviewJob.' })
  async changeJobState(
    @Args('job', { type: () => ID }, JobPipe) job: Job,
    @Args('newState', { type: () => JobState }) newState: JobState,
    @CurrentUser() user: User,
    @Args('note', { type: () => String, nullable: true }) note?: string
  ): Promise<Job> {
    if (newState !== JobState.SUBMITTED && newState !== JobState.CLOSED) {
      throw new BadRequestException('Only submission and close-out go through changeJobState. Use reviewJob for review decisions.');
    }
    // A new job is submitted by createJob; the only submission here is a resubmission. Without this a closed (or any)
    // job could be put back in the review queue without its SOW or invoice knowing.
    if (newState === JobState.SUBMITTED && job.state !== JobState.CHANGES_REQUESTED) {
      throw new BadRequestException('Only a job sent back for changes can be resubmitted.');
    }
    // Closing twice would overwrite where the job was closed from, which reopening returns it to.
    if (newState === JobState.CLOSED && job.state === JobState.CLOSED) {
      throw new BadRequestException('This job is already closed.');
    }

    const isStaff = (user.realm_access?.roles ?? []).includes(Role.DamplabStaff);
    if (!isStaff) {
      const isOwner = isJobMember(job, user);
      const isResubmission = job.state === JobState.CHANGES_REQUESTED && newState === JobState.SUBMITTED;
      if (!isOwner || !isResubmission) {
        throw new ForbiddenException('You do not have permission to change the state of this job');
      }
    }

    const previousState = job.state;
    const wasResubmission = previousState === JobState.CHANGES_REQUESTED && newState === JobState.SUBMITTED;
    const updated = (newState === JobState.CLOSED ? await this.jobService.markClosed(job) : await this.jobService.updateState(job, newState, null))!;

    // Recorded after the state actually moved, so a failed transition leaves no
    // entry. A resubmission is called out by name: "Submitted" on the second
    // pass would read as a duplicate of the original submission.
    const historyNote = note?.trim() || (wasResubmission ? 'Resubmitted' : JobResolver.STATE_EVENT_NOTES[newState]);
    if (historyNote) {
      await this.jobVersionService.appendStateEvent(updated, newState, this.versionAuthor(user, updated), historyNote);
    }

    // Activity event for state transitions not covered by createJob or reviewJob.
    if (newState === JobState.CLOSED || wasResubmission) {
      await this.activityService.createEvent({
        type: wasResubmission ? ActivityEventType.JOB_SUBMITTED : ActivityEventType.JOB_CLOSED,
        message: wasResubmission ? `Job "${updated.name}" resubmitted` : `Job "${updated.name}" closed`,
        actorDisplayName: user.preferred_username ?? user.email ?? undefined,
        jobId: String(updated._id)
      });
    }

    // A resubmission can carry changed sequences, so it would re-screen. Same
    // fire-and-forget call as on submission, and likewise a no-op while
    // AUTO_SCREENING_ENABLED is off: staff's Screen creates the run.
    if (wasResubmission) {
      this.jobScreeningService.screenJobInBackground(String(updated._id), user.sub);
    }

    return updated;
  }

  @Mutation(() => Job, {
    description:
      'Staff-only. Reopen a closed job, returning it to the state it was closed from (a job closed before closes were recorded returns to the last state in its history). Its SOW, invoices and files are left as they are.'
  })
  @RequirePermission(Permission.JobsViewAll)
  async reopenJob(@Args('jobId', { type: () => ID }) jobId: string, @CurrentUser() user: User, @Args('note', { type: () => String, nullable: true }) note?: string): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    if (job.state !== JobState.CLOSED) throw new BadRequestException('Only a closed job can be reopened.');
    const target = reopenTarget(job, await this.jobVersionService.listByJob(String(job._id)));
    if (!target) throw new BadRequestException('This job cannot be reopened: nothing records the state it was closed from.');
    const updated = await this.jobService.reopen(String(job._id), target.state, target.customerActionRequired);
    if (!updated) throw new BadRequestException('This job is no longer closed; reload it.');
    const label = JobResolver.STATE_LABELS[target.state];
    await this.jobVersionService.appendStateEvent(updated, target.state, this.versionAuthor(user, updated), note?.trim() ? `Reopened: ${note.trim()}` : 'Reopened');
    await this.activityService.createEvent({
      type: ActivityEventType.JOB_STATE_CHANGED,
      message: `Job "${updated.name}" reopened (back to ${label})`,
      actorDisplayName: user.preferred_username ?? user.email ?? undefined,
      jobId: String(updated._id)
    });
    return updated;
  }

  @Mutation(() => Job, {
    description: 'Staff-only. Accept the exact latest job version or request a specific customer action.'
  })
  @Roles(Role.DamplabStaff)
  async reviewJob(@Args('input', { type: () => ReviewJobInput }) input: ReviewJobInput, @CurrentUser() user: User): Promise<Job> {
    const reviewed = await this.jobReviewService.reviewJob(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
    const title = JobResolver.REVIEW_NOTIFICATION_TITLES[input.decision] ?? 'Your job was reviewed';
    // Keyed on the review's own operation id, so a retried review makes one
    // notification per recipient rather than one per attempt.
    this.notificationDispatch.dispatch({
      eventType: 'JOB_REVIEWED',
      title,
      message: input.message?.trim() || `${title}: "${reviewed?.name ?? 'your job'}"`,
      jobId: input.jobId,
      actorSub: user.sub,
      actorDisplayName: user.preferred_username ?? user.email ?? undefined,
      operationId: `job-reviewed:${input.operationId}`
    });
    return reviewed;
  }

  @Mutation(() => Job, {
    description: 'Job-owner-only. Complete the currently requested review action and return the job to staff.'
  })
  async respondToJobReview(@Args('input', { type: () => RespondToJobReviewInput }) input: RespondToJobReviewInput, @CurrentUser() user: User): Promise<Job> {
    return this.jobReviewService.respondToJobReview(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
  }

  @Mutation(() => Job, {
    description: 'Job-owner-only. Decline the workflow the lab asked you to approve, with a required reason posted to the comment thread. Returns the job to the lab; it is not terminal.'
  })
  async rejectJobReview(@Args('input', { type: () => RejectJobReviewInput }) input: RejectJobReviewInput, @CurrentUser() user: User): Promise<Job> {
    return this.jobReviewService.rejectJobReview(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
  }

  @Mutation(() => Job, {
    description: 'Job-owner-only. Cancel the job outright, with a required reason. Allowed until the Statement of Work is countersigned; any SOW still standing is cancelled with it.'
  })
  async cancelJob(@Args('input', { type: () => CancelJobInput }) input: CancelJobInput, @CurrentUser() user: User): Promise<Job> {
    return this.jobReviewService.cancelJob(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
  }

  @Mutation(() => Job, {
    description: "Job-owner-only. Ask the lab for access to edit this job's workflow. Grants nothing on its own — staff open the editor with reviewJob(REQUEST_EDITS). Allowed until the SOW is signed."
  })
  async requestJobEditAccess(@Args('input', { type: () => RequestJobEditAccessInput }) input: RequestJobEditAccessInput, @CurrentUser() user: User): Promise<Job> {
    return this.jobReviewService.requestJobEditAccess(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
  }

  @Mutation(() => Job, {
    description: "Staff-only. Take a job back from the customer, restoring the workflow to the version they were handed. Their own versions stay in the job's history."
  })
  @Roles(Role.DamplabStaff)
  async withdrawJobFromCustomer(@Args('input', { type: () => WithdrawJobInput }) input: WithdrawJobInput, @CurrentUser() user: User): Promise<Job> {
    return this.jobReviewService.withdrawJobFromCustomer(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
  }

  @Mutation(() => Job, {
    description: 'Staff-only. Reopen an accepted job so its spec can be edited again. Any issued Statement of Work is left alone but stops being sendable until the job is re-accepted.'
  })
  @Roles(Role.DamplabStaff)
  async withdrawJobAcceptance(@Args('input', { type: () => WithdrawJobInput }) input: WithdrawJobInput, @CurrentUser() user: User): Promise<Job> {
    return this.jobReviewService.withdrawJobAcceptance(input, {
      sub: user.sub,
      name: user.preferred_username ?? user.email ?? user.sub,
      email: user.email,
      claims: user.realm_access?.roles ?? []
    });
  }

  @Mutation(() => Job, { description: 'Restore an earlier version of the workflow graph as a new version. Available to whoever currently holds the job.' })
  async restoreJobVersion(
    @Args('jobId', { type: () => ID }) jobId: string,
    @Args('versionNumber', { type: () => Int }) versionNumber: number,
    @CurrentUser() user: User,
    @Args('note', { type: () => String, nullable: true }) note?: string
  ): Promise<Job> {
    const job = await this.jobService.findById(jobId);
    if (!job) throw new NotFoundException(`Job with ID ${jobId} not found`);
    this.assertContractWritable(job, user);

    const restored = await this.jobVersionService.restoreVersion(
      jobId,
      versionNumber,
      { role: this.authorRoleFor(user), sub: user.sub, name: user.preferred_username ?? user.email ?? '' },
      // Display label, not the raw encoded integer: the editor already sends
      // "Restored version 1.2", and a caller that omits the note should not write
      // "Restored version 1002" into the same history.
      note?.trim() || `Restored version ${JobVersionService.displayVersionLabel(versionNumber)}`
    );
    await this.sowService.syncServicesFromJobWorkflows(jobId);
    return restored;
  }

  /**
   * Replace the job's workflow graph with what the editor produced, and record
   * the result as a new version.
   *
   * Staff may edit any job that is not CLOSED. Customers may edit only a job they are a member of
   * and only while staff have enabled editing on it.
   */
  @Mutation(() => Job, {
    description: "Replace a job's workflow graph from the workflow editor and record the result as a new job version."
  })
  async saveJobWorkflows(@Args('input', { type: () => SaveJobWorkflowsInput }) input: SaveJobWorkflowsInput, @CurrentUser() user: User): Promise<Job> {
    const job = await this.jobService.findById(input.jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${input.jobId} not found`);
    }

    this.assertContractWritable(job, user);
    await this.jobService.claimSubIfPrimary(job, user);

    const author = this.versionAuthor(user, job);
    // A customer's resubmission never reaches createJob, so the answers this
    // save changes are checked here (design rule 26). Staff saves are not.
    const updated = await this.jobVersionService.saveWorkflows(input, author, {
      uploaderSub: user.sub ?? '',
      checkChangedAnswers: author.role === JobVersionAuthorRole.CUSTOMER
    });

    // The billing core has moved. This is a no-op on a job with no SOW, which is
    // most jobs being edited; where there is one it flags the document stale so
    // staff can decide whether to issue a new version for re-signature.
    await this.sowService.syncServicesFromJobWorkflows(input.jobId);

    await this.activityService.createEvent({
      type: ActivityEventType.JOB_WORKFLOWS_EDITED,
      message: `Workflows edited on job "${job.name}"${input.note ? `: ${input.note}` : ''}`,
      actorDisplayName: user.preferred_username ?? user.email ?? undefined,
      jobId: input.jobId
    });

    return updated;
  }

  @ResolveField()
  async workflows(@Parent() job: Job): Promise<Workflow[]> {
    return this.workflowService.findByIds(job.workflows.map((workflow) => workflow._id));
  }

  @ResolveField(() => [String], { name: 'memberEmails', description: 'Additional people with the same access as the primary client. Never contains the primary.' })
  memberEmails(@Parent() job: Job): string[] {
    return jobMemberEmails(job);
  }

  @ResolveField(() => String, { name: 'primaryClientEmail', description: 'The primary client: clientEmail when staff submitted on their behalf, otherwise the submitter email. Cannot be removed.' })
  primaryClientEmail(@Parent() job: Job): string {
    return jobPrimaryEmail(job) ?? '';
  }

  /**
   * Staff submit for a client by email alone, so a job can exist before its
   * client has an account and therefore before anyone knows their name. The
   * stored display name wins; without one the account is looked up by the
   * primary email on each read, so the name appears as soon as the account does.
   *
   * The username comes last, after the lookup: the client's first visit stores
   * it (claimSubIfPrimary), and it must not replace "Nia Wells" with "nwells".
   */
  @ResolveField(() => String, {
    name: 'clientName',
    nullable: true,
    description: 'The client’s name: the one stored on the job, else the name on the account with their email. Null while a client staff submitted for has no account yet.'
  })
  async clientName(@Parent() job: Job): Promise<string | null> {
    const displayName = job.clientDisplayName?.trim();
    if (displayName) return displayName;
    const username = job.username?.trim() || null;
    if (!job.submittedBy) return username;
    const email = jobPrimaryEmail(job);
    return (email ? await this.keycloakService.resolveAccountNameByEmail(email) : null) ?? username;
  }

  @ResolveField(() => [JobAttachment], {
    name: 'attachments',
    description: 'Attachments for this job, with temporary download URLs when available'
  })
  async attachments(@Parent() job: Job): Promise<JobAttachment[]> {
    this.logger.log(`Resolving attachments for jobId=${job._id}`);
    this.logger.debug(`Raw attachments from DB: ${JSON.stringify(job.attachments ?? [])}`);
    const base = (job.attachments ?? []).filter((a) => a && typeof a.filename === 'string' && a.filename.length > 0 && typeof a.key === 'string' && a.key.length > 0);
    if (!base.length) {
      return [];
    }

    const withUrls = await Promise.all(
      base.map(async (a) => {
        const url = await this.jobAttachmentsService.createPresignedDownload(a.key, a.contentType);
        const result: JobAttachment = {
          filename: a.filename,
          key: a.key,
          contentType: a.contentType,
          size: a.size,
          uploadedAt: a.uploadedAt,
          url: url ?? undefined
        };
        this.logger.debug(`Resolved attachment: ${JSON.stringify(result)}`);
        return result;
      })
    );

    return withUrls;
  }

  /**
   * Biosecurity belongs to jobs:view-all. These three are gated per field so every
   * path that returns a Job (jobsForViewer, the member-open mutations, nested Jobs)
   * is covered at once. Hidden reads as null, which all three nullable types allow.
   * Staff pass the parent through, so a job already redacted by ownJobById or the
   * Aclid refresh stays redacted.
   */
  @ResolveField(() => HomologyScreening, { name: 'homologyScreening', nullable: true })
  homologyScreening(@Parent() job: Job, @CurrentUser() user: User): HomologyScreening | null | undefined {
    return hasPermission(user, Permission.JobsViewAll) ? job.homologyScreening : null;
  }

  @ResolveField(() => AclidScreening, { name: 'aclidScreening', nullable: true })
  aclidScreening(@Parent() job: Job, @CurrentUser() user: User): AclidScreening | null | undefined {
    return hasPermission(user, Permission.JobsViewAll) ? job.aclidScreening : null;
  }

  @ResolveField(() => [ID], { name: 'screeningBatchIds', nullable: 'itemsAndList', description: 'Every SecureDNA screening batch run for this job, oldest first.' })
  screeningBatchIds(@Parent() job: Job, @CurrentUser() user: User): string[] | null | undefined {
    return hasPermission(user, Permission.JobsViewAll) ? job.screeningBatchIds : null;
  }

  @ResolveField(() => [Comment], { description: 'Staff see internal notes too; everyone else sees only what was written for the customer.' })
  async comments(@Parent() job: Job, @CurrentUser() user: User): Promise<Comment[]> {
    return this.commentService.findByJobWithVisibility(job._id, (user.realm_access?.roles ?? []).includes(Role.DamplabStaff));
  }

  @ResolveField(() => SOW, { nullable: true, description: 'SOW associated with this job' })
  async sow(@Parent() job: Job): Promise<SOW | null> {
    return this.sowService.findByJobId(job._id);
  }

  @ResolveField(() => [JobVersion], {
    description: "Saved versions of this job's workflow graph, oldest first. Staff see every row; customers see published rows plus their own."
  })
  async versions(@Parent() job: Job, @CurrentUser() user: User): Promise<JobVersion[]> {
    const all = await this.jobVersionService.listByJob(String(job._id));
    const isStaff = (user?.realm_access?.roles ?? []).includes(Role.DamplabStaff);
    // A caller without jobs:view-all never reads the screening override; legacy rows read as a plain acceptance (copies, the database is untouched).
    const visible = isStaff ? all : JobVersionService.filterVisibleToCustomer(all);
    return hasPermission(user, Permission.JobsViewAll) ? visible : visible.map(redactLegacyOverrideVersion);
  }

  @ResolveField(() => Int, {
    nullable: true,
    description: 'Newest content versionNumber on the job, including unpublished staff drafts. Used by the editor conflict check; not a customer graph source.'
  })
  async latestContentVersionNumber(@Parent() job: Job): Promise<number | null> {
    const all = await this.jobVersionService.listByJob(String(job._id));
    return JobVersionService.latestContentVersionNumber(all);
  }
}
