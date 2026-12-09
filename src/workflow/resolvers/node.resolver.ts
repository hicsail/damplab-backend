import { BadRequestException, Logger, NotFoundException, UseGuards } from '@nestjs/common';
import { WorkflowNode, WorkflowNodeState } from '../models/node.model';
import { Parent, Resolver, ResolveField, Mutation, Query, ID, Args, Float } from '@nestjs/graphql';
import { DampLabServices } from '../../services/damplab-services.services';
import { DampLabService } from '../../services/models/damplab-service.model';
import mongoose from 'mongoose';
import { WorkflowNodePipe } from '../node.pipe';
import { WorkflowNodeService } from '../services/node.service';
import { WorkflowService } from '../workflow.service';
import { Workflow } from '../models/workflow.model';
import { getMultiValueParamIds, normalizeFormDataToArray, FormDataEntry } from '../utils/form-data.util';
import JSON from 'graphql-type-json';
import { AuthRolesGuard } from '../../auth/auth.guard';
import { RequirePermission } from '../../auth/permissions/permissions.decorator';
import { Permission } from '../../auth/permissions/permission.enum';
import { LabMonitorStaffMember } from '../dtos/lab-monitor-staff.dto';
import { KeycloakService } from '../../keycloak/keycloak.service';
import { CurrentUser } from '../../auth/user.decorator';
import { User } from '../../auth/user.interface';
import { WorkflowParameterFileUpload, WorkflowParameterFileUploadRequest } from '../dtos/workflow-parameter-file.dto';
import { WorkflowParameterFilesService } from '../services/workflow-parameter-files.service';
import { ActivityService } from '../../activity/activity.service';
import { ActivityEventType } from '../../activity/activity-event.model';
import { WorkflowNodeJob } from '../dtos/workflow-node-job.dto';
import { AvailabilityService, InventoryConflict } from '../../availability/availability.service';
import { NodeArchiveFilter } from '../dtos/node-archive-filter.dto';
import { fileParameterIds, holdsStorageKey, TABLE_PARAM_TYPE } from '../utils/sample-sheet.util';

@Resolver(() => WorkflowNode)
export class WorkflowNodeResolver {
  private readonly logger = new Logger(WorkflowNodeResolver.name);

  /**
   * Missing-service ids already reported. Orphaned service references are a
   * persistent data condition, not a per-request event: without this, every
   * resolution of every affected node re-logged the same warning (observed at
   * ~10 lines/sec — 99.4% of all backend log output, enough to peg a small
   * host). Warn once per id per process; the placeholder is still returned.
   */
  private readonly warnedMissingServiceIds = new Set<string>();

  constructor(
    private readonly damplabServices: DampLabServices,
    private readonly nodeService: WorkflowNodeService,
    private readonly workflowService: WorkflowService,
    private readonly keycloakService: KeycloakService,
    private readonly workflowParameterFilesService: WorkflowParameterFilesService,
    private readonly activityService: ActivityService,
    private readonly availability: AvailabilityService
  ) {}

  /** Resolve jobId from a node via node → workflow → job. Returns undefined if the chain is broken. */
  private async resolveJobId(nodeId: string): Promise<string | undefined> {
    const job = await this.nodeService.getJobForNode(nodeId);
    return job ? String((job as any)._id) : undefined;
  }

  @Mutation(() => WorkflowNode)
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorView)
  async changeWorkflowNodeState(
    @Args('workflowNode', { type: () => ID }, WorkflowNodePipe) workflowNode: WorkflowNode,
    @Args('newState', { type: () => WorkflowNodeState }) newState: WorkflowNodeState
  ): Promise<WorkflowNode> {
    // Enforce dependency order for forward transitions only. Backward
    // transitions (undo/correction) are always allowed.
    if (newState === WorkflowNodeState.IN_PROGRESS || newState === WorkflowNodeState.COMPLETE) {
      const ready = await this.nodeService.isNodeReady(String(workflowNode._id));
      if (!ready) {
        throw new BadRequestException('This operation cannot be started yet — predecessor operations are not complete.');
      }
    }
    const updated = (await this.nodeService.updateState(workflowNode, newState))!;
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_STATE_CHANGED,
      message: `Moved "${serviceName}" to ${newState}`,
      actorDisplayName: undefined,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  @Mutation(() => WorkflowNode)
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorView)
  async updateWorkflowNodeAssignee(
    @Args('workflowNode', { type: () => ID }, WorkflowNodePipe) workflowNode: WorkflowNode,
    @Args('assigneeId', { type: () => String, nullable: true }) assigneeId: string | null,
    @Args('assigneeDisplayName', { type: () => String, nullable: true }) assigneeDisplayName: string | null
  ): Promise<WorkflowNode> {
    const updated = (await this.nodeService.updateAssignee(workflowNode, assigneeId, assigneeDisplayName))!;
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_ASSIGNED,
      message: assigneeDisplayName ? `Assigned "${serviceName}" to ${assigneeDisplayName}` : `Unassigned "${serviceName}"`,
      actorDisplayName: undefined,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  @Mutation(() => WorkflowNode, { description: 'Set which inventory items a node is holding while IN_PROGRESS. Rejects items already held by another in-progress node.' })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorView)
  async setWorkflowNodeUsedInventory(
    @Args('workflowNode', { type: () => ID }, WorkflowNodePipe) workflowNode: WorkflowNode,
    @Args('inventoryIds', { type: () => [ID] }) inventoryIds: string[],
    @Args('reservationStart', { nullable: true }) reservationStart?: Date,
    @Args('reservationEnd', { nullable: true }) reservationEnd?: Date
  ): Promise<WorkflowNode> {
    const updated = (await this.nodeService.setUsedInventory(workflowNode, inventoryIds, reservationStart ?? null, reservationEnd ?? null))!;
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_INVENTORY_SET,
      message: inventoryIds.length > 0 ? `Set inventory on "${serviceName}" (${inventoryIds.length} item${inventoryIds.length === 1 ? '' : 's'})` : `Cleared inventory on "${serviceName}"`,
      actorDisplayName: undefined,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  /**
   * The bench's equipment chips: reserve or release one item for an operation.
   * `bench:use`, like the bench's step checklist; it is held by the same people as
   * `labmonitor:view`, which gates the Lab Monitor's own picker for the same hold.
   * `equipmentName` only words the activity entry.
   */
  @Mutation(() => WorkflowNode, {
    description:
      'Reserve (or release) one piece of equipment for an in-progress operation, from the technician bench. Adds to or removes from the operation’s held inventory; refused if another operation or booking holds it.'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.BenchUse)
  async setWorkflowNodeEquipmentReserved(
    @Args('workflowNode', { type: () => ID }, WorkflowNodePipe) workflowNode: WorkflowNode,
    @Args('inventoryId', { type: () => ID }) inventoryId: string,
    @Args('reserved', { type: () => Boolean }) reserved: boolean,
    @Args('equipmentName', { type: () => String, nullable: true }) equipmentName: string | null,
    @CurrentUser() user: User
  ): Promise<WorkflowNode> {
    const updated = (await this.nodeService.setEquipmentReserved(workflowNode, inventoryId, reserved))!;
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    const what = (equipmentName ?? '').trim().slice(0, 120) || 'equipment';
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_INVENTORY_SET,
      message: reserved ? `Reserved ${what} for "${serviceName}"` : `Released ${what} from "${serviceName}"`,
      actorDisplayName: user?.preferred_username || user?.email || undefined,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  @Query(() => [WorkflowNode], {
    description: 'In-progress nodes currently holding any inventory (powers the availability board).'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.InventoryRead)
  async getInProgressNodesHoldingInventory(): Promise<WorkflowNode[]> {
    return this.nodeService.getInProgressNodesHoldingInventory();
  }

  @Query(() => [InventoryConflict], {
    description: 'Inventory items unavailable in a time window — shared pool across operations + calendar bookings. Pass excludeNodeId to ignore the operation being edited.'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.InventoryRead)
  async inventoryAvailability(
    @Args('from', { nullable: true }) from?: Date,
    @Args('to', { nullable: true }) to?: Date,
    @Args('excludeNodeId', { type: () => ID, nullable: true }) excludeNodeId?: string
  ): Promise<InventoryConflict[]> {
    return this.availability.findItemConflicts({ start: from, end: to, excludeNodeId });
  }

  @Mutation(() => WorkflowNode)
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorView)
  async updateWorkflowNodeEstimatedTime(
    @Args('workflowNode', { type: () => ID }, WorkflowNodePipe) workflowNode: WorkflowNode,
    @Args('estimatedMinutes', { type: () => Float, nullable: true }) estimatedMinutes: number | null
  ): Promise<WorkflowNode> {
    const updated = (await this.nodeService.updateEstimatedMinutes(workflowNode, estimatedMinutes))!;
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_ESTIMATE_UPDATED,
      message: estimatedMinutes != null ? `Updated estimate for "${serviceName}" to ${estimatedMinutes} min` : `Cleared estimate for "${serviceName}"`,
      actorDisplayName: undefined,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  @Query(() => [WorkflowNode], {
    description: 'Nodes in this state that belong to approved-job workflows whose Statement of Work is signed (lab monitor columns by node state). Archived cards are excluded unless asked for.'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorView)
  async getLabMonitorNodes(
    @Args('nodeState', { type: () => WorkflowNodeState }) nodeState: WorkflowNodeState,
    @Args('archiveFilter', { type: () => NodeArchiveFilter, nullable: true, defaultValue: NodeArchiveFilter.ACTIVE }) archiveFilter?: NodeArchiveFilter,
    @Args('includeUnsignedSow', { type: () => Boolean, nullable: true, description: 'Staff override: also show approved jobs whose Statement of Work is unsigned, or absent. Off by default.' })
    includeUnsignedSow?: boolean
  ): Promise<WorkflowNode[]> {
    return this.nodeService.getNodesByStateForApprovedJobs(nodeState, archiveFilter ?? NodeArchiveFilter.ACTIVE, includeUnsignedSow === true);
  }

  /**
   * Archive a lab monitor card.
   *
   * `labmonitor:archive` is Administrator-only, and that is the whole distinction
   * the permission was defined to draw: everyone with `labmonitor:view` can move a
   * card to COMPLETE, but only an administrator can take it off the board.
   *
   * Nothing is deleted and the card's own state is untouched, so restoring puts it
   * back exactly where it was. The state at archive time is recorded, because an
   * admin may archive work that was still in progress.
   */
  @Mutation(() => WorkflowNode, { description: 'Archive a lab monitor card: hides it from the board while retaining everything. Administrator-only.' })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorArchive)
  async archiveWorkflowNode(@Args('workflowNode', { type: () => ID }) workflowNodeId: string, @CurrentUser() user: User): Promise<WorkflowNode> {
    const actor = user?.email || user?.preferred_username || 'unknown';
    const updated = await this.nodeService.setArchived(workflowNodeId, true, actor);
    if (!updated) {
      throw new NotFoundException(`Workflow node with ID ${workflowNodeId} not found`);
    }
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_ARCHIVED,
      message: `Archived "${serviceName}" (state at archive: ${updated.archivedFromState ?? updated.state})`,
      actorDisplayName: actor,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  @Mutation(() => WorkflowNode, { description: 'Restore an archived lab monitor card to the board. Its state was never changed, so it returns where it left off. Administrator-only.' })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorArchive)
  async unarchiveWorkflowNode(@Args('workflowNode', { type: () => ID }) workflowNodeId: string, @CurrentUser() user: User): Promise<WorkflowNode> {
    const actor = user?.email || user?.preferred_username || 'unknown';
    const updated = await this.nodeService.setArchived(workflowNodeId, false, actor);
    if (!updated) {
      throw new NotFoundException(`Workflow node with ID ${workflowNodeId} not found`);
    }
    const serviceName = this.nodeDisplayName(updated);
    const jobId = await this.resolveJobId(String(updated._id));
    await this.activityService.createEvent({
      type: ActivityEventType.LAB_NODE_UNARCHIVED,
      message: `Restored "${serviceName}" to the board`,
      actorDisplayName: actor,
      jobId,
      workflowNodeId: String(updated._id),
      serviceName
    });
    return updated;
  }

  /** The label every activity event in this resolver uses for a node. */
  private nodeDisplayName(node: WorkflowNode): string {
    return (typeof (node as any)?.label === 'string' && String((node as any).label).trim()) || (node as any)?.service?.name || 'Service';
  }

  @Query(() => [WorkflowNode], {
    description: 'Operations (workflow nodes) assigned to the current staff member — powers the technician bench view.'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.BenchUse)
  async assignedOperations(@CurrentUser() user: User): Promise<WorkflowNode[]> {
    if (!user?.sub) return [];
    return this.nodeService.getNodesByAssignee(user.sub);
  }

  @Mutation(() => WorkflowNode, {
    description: 'Set the protocols.io step ids a technician has checked off for an operation (bench view). Replaces the full set.'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.BenchUse)
  async setWorkflowNodeCompletedSteps(
    @Args('workflowNode', { type: () => ID }, WorkflowNodePipe) workflowNode: WorkflowNode,
    @Args('completedSteps', { type: () => [String] }) completedSteps: string[]
  ): Promise<WorkflowNode> {
    return (await this.nodeService.setCompletedSteps(workflowNode, completedSteps))!;
  }

  @Query(() => [LabMonitorStaffMember], {
    description: 'Staff members available for assignment on lab monitor cards. Sourced from Keycloak group (damplab-staff) when configured, else LAB_MONITOR_STAFF env.'
  })
  @UseGuards(AuthRolesGuard)
  @RequirePermission(Permission.LabMonitorView)
  async getLabMonitorStaffList(): Promise<LabMonitorStaffMember[]> {
    if (this.keycloakService.isConfigured()) {
      return this.keycloakService.getLabStaffGroupMembers();
    }
    const raw = process.env.LAB_MONITOR_STAFF;
    if (!raw || typeof raw !== 'string') return [];
    try {
      const parsed = globalThis.JSON.parse(raw) as Array<{ id: string; displayName: string }>;
      return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.id === 'string' && typeof x.displayName === 'string') : [];
    } catch {
      return [];
    }
  }

  @Mutation(() => [WorkflowParameterFileUpload], {
    description: 'Create presigned S3 URLs to upload one or more workflow parameter files during final job submission.'
  })
  @UseGuards(AuthRolesGuard)
  async createWorkflowParameterUploadUrls(
    @Args('files', { type: () => [WorkflowParameterFileUploadRequest] }) files: WorkflowParameterFileUploadRequest[],
    @CurrentUser() user: User
  ): Promise<WorkflowParameterFileUpload[]> {
    const userSub = user.sub ?? 'anonymous';
    return Promise.all(
      files.map((file) =>
        this.workflowParameterFilesService.createPresignedUpload({
          userSub,
          clientToken: file.clientToken,
          filename: file.filename,
          contentType: file.contentType,
          size: file.size
        })
      )
    );
  }

  @ResolveField(() => Workflow, { nullable: true, description: 'Parent workflow containing this node' })
  async workflow(@Parent() node: WorkflowNode): Promise<Workflow | null> {
    return this.workflowService.findWhereNodeId(node._id);
  }

  @ResolveField(() => WorkflowNodeJob, { nullable: true, description: 'Parent job (for bench-view context + per-operation note scoping)' })
  async job(@Parent() node: WorkflowNode): Promise<WorkflowNodeJob | null> {
    const job = await this.nodeService.getJobForNode(node._id);
    if (!job) return null;
    return { id: String((job as any)._id), name: (job as any).name, jobId: (job as any).jobId };
  }

  @ResolveField()
  async service(@Parent() node: WorkflowNode): Promise<DampLabService> {
    if (node.service instanceof mongoose.Types.ObjectId) {
      const id = node.service.toString();
      const service = await this.damplabServices.findOne(id);
      if (service !== null) {
        return service;
      }
      if (!this.warnedMissingServiceIds.has(id)) {
        this.warnedMissingServiceIds.add(id);
        this.logger.warn(`Missing DampLabService ${id} (first seen on workflow node ${node._id}); returning placeholder. Further occurrences of this id are suppressed.`);
      }
      return this.damplabServices.placeholderForMissingService(id);
    }
    return node.service as DampLabService;
  }

  /**
   * Returns formData as a canonical array of { id, value }. Multi-value parameters have value: string[].
   * Converts legacy object-shaped formData when present in the DB.
   */
  @ResolveField(() => JSON)
  async formData(@Parent() node: WorkflowNode): Promise<FormDataEntry[]> {
    const service = node.service instanceof mongoose.Types.ObjectId ? await this.damplabServices.findOne(node.service.toString()) : (node.service as DampLabService);
    const multiValueParamIds = service?.parameters ? getMultiValueParamIds(service.parameters) : new Set<string>();
    const normalized = normalizeFormDataToArray(node.formData, multiValueParamIds);
    // `file` and `sampleSheet` values are stored the same way — a JSON string of
    // { key, filename, contentType, size, ... } — and both get a short-lived
    // download URL here. The value may also arrive as an already-parsed object:
    // the job editor round-trips what this resolver returned, so a stale `url`
    // from an earlier read is replaced rather than handed back.
    const fileParamIds = new Set<string>(fileParameterIds(service?.parameters));
    // Parameters stored as `table`: before table-upload they never held a file.
    const gridParamIds = new Set<string>(
      Array.isArray(service?.parameters) ? service.parameters.filter((p: any) => p && typeof p.id === 'string' && p.type === TABLE_PARAM_TYPE).map((p: any) => p.id) : []
    );

    const enrichFileMeta = async (raw: unknown): Promise<string | number | boolean | Record<string, unknown> | null> => {
      if (raw === null || raw === undefined) return null;
      if (typeof raw !== 'string' && (typeof raw !== 'object' || Array.isArray(raw))) {
        return null;
      }
      let parsed: any = raw;
      if (typeof raw === 'string') {
        try {
          parsed = globalThis.JSON.parse(raw);
        } catch {
          return raw;
        }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.key !== 'string' || parsed.key.length === 0) {
        return typeof raw === 'string' ? raw : (raw as Record<string, unknown>);
      }
      const url = await this.workflowParameterFilesService.createPresignedDownload(parsed.key, parsed.contentType);
      return { ...parsed, url: url ?? undefined };
    };

    // The node's own copy of its parameters, saved with the job, still says which answers were files after the
    // catalog removes the parameter or changes its type — so a stored file never loses its download link. For those
    // only a value with a storage key is linked; anything else is handed back exactly as stored.
    const nodeParameters = (node.reactNode as any)?.data?.parameters;
    const fromNodeOnly = new Set<string>(fileParameterIds(nodeParameters).filter((id) => !fileParamIds.has(id)));
    const linkIfStored = async (value: unknown): Promise<unknown> => (holdsStorageKey(value) ? enrichFileMeta(value) : value);

    const enriched: FormDataEntry[] = await Promise.all(
      normalized.map(async (entry) => {
        if (fromNodeOnly.has(entry.id)) {
          return { ...entry, value: Array.isArray(entry.value) ? await Promise.all(entry.value.map(linkIfStored)) : await linkIfStored(entry.value) } as FormDataEntry;
        }
        if (!fileParamIds.has(entry.id)) return entry;
        // Whatever is stored on a `table` parameter without a storage key — the
        // old empty string, text, a number — is handed back exactly as stored,
        // as it always was. The job editor round-trips what this returns, so
        // altering it here would rewrite the answer on the next save.
        if (gridParamIds.has(entry.id) && !holdsStorageKey(entry.value)) return entry;
        if (Array.isArray(entry.value)) {
          const values = await Promise.all(entry.value.map((v) => enrichFileMeta(v)));
          return { ...entry, value: values };
        }
        const value = await enrichFileMeta(entry.value);
        return { ...entry, value };
      })
    );
    return enriched;
  }
}
