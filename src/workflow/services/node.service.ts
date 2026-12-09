import { BadRequestException, Injectable, Inject, NotFoundException, forwardRef } from '@nestjs/common';
import { ParameterSnapshotEntry } from '../models/parameter-snapshot.model';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import mongoose from 'mongoose';
import { WorkflowNode, WorkflowNodeDocument, WorkflowNodeState } from '../models/node.model';
import { AddNodeInputFull } from '../dtos/add-node.input';
import { Workflow, WorkflowDocument } from '../models/workflow.model';
import { WorkflowEdge, WorkflowEdgeDocument } from '../models/edge.model';
import { readyOperationIds } from '../utils/operation-readiness';
import { FormDataEntry, normalizeFormDataToArray } from '../utils/form-data.util';
import { JobService } from '../../job/job.service';
import { archiveQuery, NodeArchiveFilter } from '../dtos/node-archive-filter.dto';
import { Job } from '../../job/job.model';
import { AvailabilityService, InventoryConflict } from '../../availability/availability.service';

@Injectable()
export class WorkflowNodeService {
  constructor(
    @InjectModel(WorkflowNode.name) private readonly workflowNodeModel: Model<WorkflowNodeDocument>,
    @InjectModel(Workflow.name) private readonly workflowModel: Model<WorkflowDocument>,
    @InjectModel(WorkflowEdge.name) private readonly workflowEdgeModel: Model<WorkflowEdgeDocument>,
    @Inject(forwardRef(() => JobService)) private readonly jobService: JobService,
    private readonly availability: AvailabilityService
  ) {}

  async create(newNode: AddNodeInputFull): Promise<WorkflowNode> {
    // TODO: Ensure the fields are valid
    const node = { ...newNode, service: newNode.service!._id };
    return this.workflowNodeModel.create(node);
  }

  async getByID(id: string): Promise<WorkflowNode | null> {
    return this.workflowNodeModel.findById(id);
  }

  /**
   * Remove all nodes whose ID is in the given list
   */
  async removeByIDs(ids: string[]): Promise<void> {
    await this.workflowNodeModel.deleteMany({ _id: { $in: ids } });
  }

  /**
   * Get all nodes whose ID is in the given list, in the order they were asked for.
   *
   * `$in` does not preserve the order of its argument — Mongo returns documents in
   * natural (creation) order. A workflow's `nodes` array holds the graph's flow
   * order, established breadth-first at submit time, so returning natural order
   * here silently re-sorts every operation list into the order nodes happened to
   * be created. That is invisible on a fresh submission, where the two coincide,
   * and shows up the moment an edit inserts a node into the middle of a chain.
   *
   * Ids with no matching document are dropped rather than left as holes.
   */
  async getByIDs(ids: string[]): Promise<WorkflowNode[]> {
    const nodes = await this.workflowNodeModel.find({ _id: { $in: ids } });

    const byId = new Map(nodes.map((node) => [String(node._id), node]));
    return ids.flatMap((id) => {
      const node = byId.get(String(id));
      return node ? [node] : [];
    });
  }

  async updateState(node: WorkflowNode, newState: WorkflowNodeState): Promise<WorkflowNode | null> {
    const update: Record<string, unknown> = { state: newState };
    if (newState === WorkflowNodeState.IN_PROGRESS && !node.startedAt) {
      update.startedAt = new Date();
    }
    // Auto-release inventory when leaving IN_PROGRESS. Going back to QUEUED
    // also releases (staff might undo a mistaken start). Going to COMPLETE
    // releases as well — the work is done.
    if (newState !== WorkflowNodeState.IN_PROGRESS) {
      update.usedInventory = [];
      update.inventoryReservationStart = undefined;
      update.inventoryReservationEnd = undefined;
    }
    return this.workflowNodeModel.findOneAndUpdate({ _id: node._id }, { $set: update }, { new: true });
  }

  /**
   * Set the inventory items a node is holding. Enforces exclusivity: rejects
   * if any of the requested items is already held by a different IN_PROGRESS
   * node. Caller is expected to have already verified the node itself is in
   * IN_PROGRESS (UI hides the picker otherwise).
   */
  async setUsedInventory(node: WorkflowNode, inventoryIds: string[], reservationStart?: Date | null, reservationEnd?: Date | null): Promise<WorkflowNode | null> {
    const oids = (inventoryIds || []).map((id) => new mongoose.Types.ObjectId(id));
    if (reservationStart && reservationEnd && new Date(reservationEnd).getTime() <= new Date(reservationStart).getTime()) {
      throw new BadRequestException('Reservation end must be after the start.');
    }
    if (oids.length > 0) {
      // Shared availability pool: conflicts with other operations AND with timed calendar bookings.
      const conflicts = await this.availability.findItemConflicts({
        itemIds: inventoryIds,
        start: reservationStart,
        end: reservationEnd,
        excludeNodeId: String(node._id)
      });
      if (conflicts.length > 0) {
        const detail = conflicts.map((c) => `${c.itemId} — ${c.label}`).join('; ');
        throw new BadRequestException(`Inventory unavailable for the selected time: ${detail}`);
      }
    }
    return this.workflowNodeModel
      .findOneAndUpdate(
        { _id: node._id },
        { $set: { usedInventory: oids, inventoryReservationStart: reservationStart ?? undefined, inventoryReservationEnd: reservationEnd ?? undefined } },
        { new: true }
      )
      .exec();
  }

  /**
   * Reserve or release ONE piece of equipment for an operation — the bench's
   * click on an equipment chip under a protocol step.
   *
   * The same hold the Lab Monitor's picker sets (`usedInventory`), so it shows on
   * the Lab Monitor, the Inventory page and the booking calendar's conflicts, and
   * is released with every other hold when the operation leaves IN_PROGRESS. It
   * differs from `setUsedInventory` in touching one item atomically (`$addToSet` /
   * `$pull`) rather than replacing the list, so a bench click cannot drop an item
   * the Lab Monitor added a moment before.
   *
   * Only while the operation is IN_PROGRESS: a queued node's hold blocks nobody
   * (`AvailabilityService` skips it), so accepting one would show "Reserved" for a
   * reservation the lab does not honour.
   */
  async setEquipmentReserved(node: WorkflowNode, inventoryId: string, reserved: boolean): Promise<WorkflowNode | null> {
    if (!mongoose.Types.ObjectId.isValid(inventoryId)) throw new BadRequestException('That is not a valid equipment id.');
    const oid = new mongoose.Types.ObjectId(inventoryId);
    if (!reserved) {
      return this.workflowNodeModel.findOneAndUpdate({ _id: node._id }, { $pull: { usedInventory: oid } }, { new: true }).exec();
    }
    if (node.state !== WorkflowNodeState.IN_PROGRESS) {
      throw new BadRequestException('Start the operation before reserving its equipment. A reservation lasts while the operation is in progress.');
    }
    const window = { itemIds: [inventoryId], start: node.inventoryReservationStart ?? null, end: node.inventoryReservationEnd ?? null, excludeNodeId: String(node._id) };
    const describe = (conflicts: InventoryConflict[]): string => conflicts.map((c) => c.label).join('; ');
    const before = await this.availability.findItemConflicts(window);
    if (before.length > 0) throw new BadRequestException(`That equipment is already in use (${describe(before)}).`);

    // Filter on state too, so an operation completed between the read and this write is not given a hold.
    const updated = await this.workflowNodeModel
      .findOneAndUpdate({ _id: node._id, state: WorkflowNodeState.IN_PROGRESS }, { $addToSet: { usedInventory: oid } }, { new: true })
      .exec();
    if (!updated) throw new BadRequestException('The operation is no longer in progress, so its equipment cannot be reserved.');

    // Two benches can pass the pre-check together. Same guard as a booking: look
    // again and back out, so the item never ends up held twice.
    const after = await this.availability.findItemConflicts(window);
    if (after.length > 0) {
      await this.workflowNodeModel.updateOne({ _id: node._id }, { $pull: { usedInventory: oid } }).exec();
      throw new BadRequestException(`That equipment was just reserved elsewhere (${describe(after)}).`);
    }
    return updated;
  }

  /** All in-progress nodes that currently hold any inventory (for the availability board). */
  async getInProgressNodesHoldingInventory(): Promise<WorkflowNode[]> {
    return this.workflowNodeModel.find({ state: WorkflowNodeState.IN_PROGRESS, usedInventory: { $exists: true, $ne: [] } }).exec();
  }

  /**
   * Assign or **unassign** an operation.
   *
   * `$unset` on the clear path, not `$set` to undefined: Mongoose strips undefined
   * values out of `$set`, so the previous version made unassigning a silent no-op —
   * the mutation returned success and the old assignee stayed. Same trap the Job
   * archive code documents (`job.service.ts`).
   *
   * It matters more now: the merged jobs page's "Worked by me" scope and its
   * technician filter both join on `assigneeId`, so a stale one keeps a technician
   * attached to work they were taken off.
   */
  async updateAssignee(node: WorkflowNode, assigneeId: string | null, assigneeDisplayName: string | null): Promise<WorkflowNode | null> {
    const update = assigneeId ? { $set: { assigneeId, assigneeDisplayName: assigneeDisplayName ?? undefined } } : { $unset: { assigneeId: '', assigneeDisplayName: '' } };
    return this.workflowNodeModel.findOneAndUpdate({ _id: node._id }, update, { new: true });
  }

  /** Same `$unset` reasoning as `updateAssignee`: clearing an estimate was a no-op. */
  async updateEstimatedMinutes(node: WorkflowNode, estimatedMinutes: number | null): Promise<WorkflowNode | null> {
    const update = estimatedMinutes == null ? { $unset: { estimatedMinutes: '' } } : { $set: { estimatedMinutes } };
    return this.workflowNodeModel.findOneAndUpdate({ _id: node._id }, update, { new: true });
  }

  /**
   * All operations (nodes) assigned to a given user, for the technician bench view.
   *
   * Each node is annotated with the workflow it belongs to and whether anything
   * upstream is still holding it up, so the bench can offer "only what I can
   * start now". Both answers need the *whole* workflow — a blocking predecessor
   * is routinely assigned to somebody else — so they are resolved here, in two
   * queries for the entire bench, rather than through the per-node `workflow`
   * resolve field, which would be one round trip per row.
   */
  async getNodesByAssignee(assigneeId: string): Promise<WorkflowNode[]> {
    if (!assigneeId) return [];
    const nodes = await this.workflowNodeModel.find({ assigneeId }).exec();
    if (nodes.length === 0) return [];

    const workflows = await this.workflowModel
      .find({ nodes: { $in: nodes.map((n) => n._id) } })
      .select('nodes edges')
      .lean()
      .exec();

    // Every node of every workflow involved, not just this user's: readiness is a
    // property of the graph, and most of the graph belongs to other people.
    const allNodeIds = workflows.flatMap((w) => (w.nodes ?? []).map(String));
    const [states, edges] = await Promise.all([
      this.workflowNodeModel
        .find({ _id: { $in: allNodeIds } })
        .select('state')
        .lean()
        .exec(),
      this.workflowEdgeModel
        .find({ _id: { $in: workflows.flatMap((w) => (w.edges ?? []).map(String)) } })
        .select('source target')
        .lean()
        .exec()
    ]);
    const stateById = new Map(states.map((n) => [String(n._id), n.state as WorkflowNodeState]));
    const edgeById = new Map(edges.map((e) => [String(e._id), e]));

    const ready = new Set<string>();
    const workflowIdByNode = new Map<string, string>();
    for (const workflow of workflows) {
      const nodeIds = (workflow.nodes ?? []).map(String);
      for (const id of nodeIds) workflowIdByNode.set(id, String(workflow._id));
      const readyHere = readyOperationIds({
        nodes: nodeIds.map((id) => ({ id, state: stateById.get(id) ?? WorkflowNodeState.QUEUED })),
        edges: (workflow.edges ?? [])
          .map((id) => edgeById.get(String(id)))
          .filter((e): e is typeof edges[number] => Boolean(e))
          .map((e) => ({ source: String(e.source), target: String(e.target) }))
      });
      for (const id of readyHere) ready.add(id);
    }

    // Attached to the returned documents so the resolve fields are a plain read.
    // A node reached by any other query keeps `undefined` there, which those
    // fields report as null rather than guessing.
    for (const node of nodes) {
      (node as any).workflowId = workflowIdByNode.get(String(node._id)) ?? null;
      (node as any).isReadyToStart = ready.has(String(node._id));
    }
    return nodes;
  }

  /** Persist the protocols.io step ids a technician has checked off for an operation. */
  /**
   * Overwrite one parameter's value on a node, leaving every other entry as it
   * was. `multiValueParamIds` must come from the node's service: normalising
   * without it would collapse a multi-value parameter to its first value.
   */
  async setFormDataValue(
    node: WorkflowNode,
    parameterId: string,
    value: string,
    multiValueParamIds: Set<string>,
    /** The node's new fallback price, given the formData as it will be stored. */
    priceFor?: (formData: FormDataEntry[]) => number,
    /** The node's parameter snapshot, given the formData as it will be stored. */
    snapshotFor?: (formData: FormDataEntry[]) => ParameterSnapshotEntry[]
  ): Promise<WorkflowNode> {
    const entries = normalizeFormDataToArray(node.formData, multiValueParamIds);
    const index = entries.findIndex((entry) => entry.id === parameterId);
    if (index === -1) entries.push({ id: parameterId, value });
    else entries[index] = { ...entries[index], value };
    const $set: Record<string, unknown> = { formData: entries };
    if (priceFor) $set.price = priceFor(entries);
    if (snapshotFor) $set.parameterSnapshot = snapshotFor(entries);
    const updated = await this.workflowNodeModel.findOneAndUpdate({ _id: node._id }, { $set }, { new: true });
    if (!updated) throw new NotFoundException(`WorkflowNode with ID ${node._id} not found`);
    return updated;
  }

  /**
   * Check whether a node's predecessors are all COMPLETE, using the same
   * readiness logic the bench view relies on.
   */
  async isNodeReady(nodeId: string): Promise<boolean> {
    const workflow = await this.workflowModel
      .findOne({ nodes: new mongoose.Types.ObjectId(nodeId) })
      .lean()
      .exec();
    if (!workflow) return true;
    const nodeIds = (workflow.nodes ?? []).map(String);
    const edgeIds = (workflow.edges ?? []).map(String);
    const [states, edges] = await Promise.all([
      this.workflowNodeModel
        .find({ _id: { $in: nodeIds } })
        .select('_id state')
        .lean()
        .exec(),
      this.workflowEdgeModel
        .find({ _id: { $in: edgeIds } })
        .select('source target')
        .lean()
        .exec()
    ]);
    const ready = readyOperationIds({
      nodes: states.map((n) => ({ id: String(n._id), state: (n.state as WorkflowNodeState) ?? WorkflowNodeState.QUEUED })),
      edges: edges.map((e) => ({ source: String(e.source), target: String(e.target) }))
    });
    return ready.has(String(nodeId));
  }

  async setCompletedSteps(node: WorkflowNode, completedSteps: string[]): Promise<WorkflowNode | null> {
    const unique = Array.from(new Set((completedSteps ?? []).map((s) => String(s))));
    return this.workflowNodeModel.findOneAndUpdate({ _id: node._id }, { $set: { completedSteps: unique } }, { new: true }).exec();
  }

  /** Find the job a node belongs to (node -> workflow -> job), for bench-view context + note scoping. */
  async getJobForNode(nodeId: string): Promise<Job | null> {
    const workflow = await this.workflowModel.findOne({ nodes: nodeId }).exec();
    if (!workflow) return null;
    return this.jobService.findByWorkflow(workflow as unknown as Workflow);
  }

  /**
   * Nodes in this state that belong to workflows on approved jobs whose SOW is
   * signed (for lab monitor by node state).
   *
   * `includeUnsignedSow` is the staff override; see
   * `JobService.getWorkflowIdsForApprovedJobs`.
   */
  async getNodesByStateForApprovedJobs(nodeState: WorkflowNodeState, archiveFilter: NodeArchiveFilter = NodeArchiveFilter.ACTIVE, includeUnsignedSow = false): Promise<WorkflowNode[]> {
    const approvedWorkflowIds = await this.jobService.getWorkflowIdsForApprovedJobs({ includeUnsignedSow });
    if (approvedWorkflowIds.length === 0) return [];
    const workflows = await this.workflowModel
      .find({ _id: { $in: approvedWorkflowIds } })
      .select('nodes')
      .lean()
      .exec();
    const nodeIds = workflows.flatMap((w) => (w.nodes ?? []).map((id) => id.toString()));
    if (nodeIds.length === 0) return [];
    return this.workflowNodeModel.find({ _id: { $in: nodeIds }, state: nodeState, ...archiveQuery(archiveFilter) }).exec();
  }

  /**
   * Archive or restore a lab monitor card.
   *
   * Mirrors `JobService.setArchived`, including the `$unset`: Mongoose strips
   * undefined values from `$set`, so setting the audit fields to undefined would
   * leave them behind and make a restored card still look archived-by-someone.
   * The node's own `state` is left untouched, so restoring puts it back exactly
   * where it was on the board.
   */
  async setArchived(nodeId: string, archived: boolean, actor?: string): Promise<WorkflowNode | null> {
    const node = await this.workflowNodeModel.findById(nodeId).exec();
    if (!node) {
      throw new NotFoundException(`Workflow node with ID ${nodeId} not found`);
    }
    if (archived) {
      return this.workflowNodeModel
        .findOneAndUpdate({ _id: nodeId }, { $set: { isArchived: true, archivedAt: new Date(), archivedBy: actor ?? 'unknown', archivedFromState: node.state } }, { new: true })
        .exec();
    }
    return this.workflowNodeModel.findOneAndUpdate({ _id: nodeId }, { $set: { isArchived: false }, $unset: { archivedAt: '', archivedBy: '', archivedFromState: '' } }, { new: true }).exec();
  }
}
