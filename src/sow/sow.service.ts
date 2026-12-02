import { Injectable, BadRequestException, NotFoundException, Inject, forwardRef, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SOW, SOWDocument, SOWStatus } from './sow.model';
import { CreateSOWInput } from './dto/create-sow.input';
import { UpdateSOWInput } from './dto/update-sow.input';
import { JobService } from '../job/job.service';
import { Job } from '../job/job.model';
import { DampLabServices } from '../services/damplab-services.services';
import { calculateServiceCostBreakdown, equipmentLineDescription, extractRunCount, splitContractedLines, sumLineCosts, CustomerCategory } from '../pricing/service-pricing.util';
import { SowVersionService } from './sow-version.service';
import { applyLineOverrides, byNodeId, linkLineNodeIds, overridesOnLines, sameLineOverrides, JobStep, LineOverride } from './line-overrides';
import { SowVersionInputs, SowPeriod } from './sow-version.model';
import { labCalendarDay, adjustmentAmount, adjustmentMultiplier, periodOfPerformanceSpan } from './sow-field-calculator';
import { equipmentSeedPeriods } from './sow-equipment-seed';
import { WorkflowService } from '../workflow/workflow.service';
import { WorkflowNodeService } from '../workflow/services/node.service';

@Injectable()
export class SOWService {
  private readonly logger = new Logger(SOWService.name);

  constructor(
    @InjectModel(SOW.name) private readonly sowModel: Model<SOWDocument>,
    private readonly dampLabServices: DampLabServices,
    @Inject(forwardRef(() => JobService))
    private readonly jobService: JobService,
    // Circular by design: SOWService creates version 1, and SowVersionService
    // writes billing changes back through SOWService. Both sides need forwardRef.
    @Inject(forwardRef(() => SowVersionService))
    private readonly sowVersionService: SowVersionService,
    @Inject(forwardRef(() => WorkflowService))
    private readonly workflowService: WorkflowService,
    @Inject(forwardRef(() => WorkflowNodeService))
    private readonly workflowNodeService: WorkflowNodeService
  ) {}

  /**
   * Server-assigned SOW number for a new SOW. Clients must not supply sowNumber.
   * Prefer `SOW <5-digit job display id>` when the job has one and it is unused; otherwise global sequence.
   */
  private async resolveSowNumberForNewSow(job: Job): Promise<string> {
    const display = (job as any).jobId as string | undefined;
    if (display != null && String(display).trim() !== '') {
      const digits = String(display).replace(/\D/g, '');
      const core = digits || String(display).trim();
      const candidate = `SOW ${core.padStart(5, '0')}`;
      const taken = await this.sowModel.findOne({ sowNumber: candidate }).exec();
      if (!taken) {
        return candidate;
      }
    }
    return this.generateSOWNumber();
  }

  /** Attempts to allocate a SOW number before giving up; see the retry in `create`. */
  private static readonly SOW_NUMBER_ATTEMPTS = 5;

  /**
   * True for a MongoDB duplicate-key rejection, optionally narrowed to one
   * indexed field. `sows` has unique indexes on both `jobId` and `sowNumber`,
   * and the two mean very different things — one is a second SOW for the same
   * job, the other is two SOWs reaching for the same number — so callers need
   * to tell them apart rather than treating every 11000 alike.
   */
  private static isDuplicateKeyError(error: unknown, key?: string): boolean {
    const candidate = error as { code?: number; keyPattern?: Record<string, unknown> } | null;
    if (candidate?.code !== 11000) return false;
    if (!key) return true;
    return Object.prototype.hasOwnProperty.call(candidate.keyPattern ?? {}, key);
  }

  /** The numeric part of a SOW number, or null if it does not parse. */
  static parseSowNumber(sowNumber: unknown): number | null {
    if (typeof sowNumber !== 'string') return null;
    const match = sowNumber.match(/SOW\s+(\d+)/i);
    if (!match) return null;
    const n = parseInt(match[1], 10);
    return Number.isFinite(n) ? n : null;
  }

  /** Every SOW number uses this width, so ordering and formatting stay consistent. */
  static formatSowNumber(n: number): string {
    return `SOW ${String(n).padStart(5, '0')}`;
  }

  /**
   * Next SOW number in sequence.
   *
   * The highest existing number is found numerically, not by sorting the strings.
   * A string sort over mixed widths ranks "SOW 013" above "SOW 00099", so the old
   * implementation could pick a lower number as the maximum and hand back one that
   * was already taken — which the unique index then rejects, failing SOW creation
   * outright. Numbers are also emitted at one consistent width now; the two
   * formats that used to coexist were what made the sort ambiguous.
   */
  async generateSOWNumber(): Promise<string> {
    const existing = await this.sowModel.find({}, { sowNumber: 1 }).lean().exec();
    const numbers = existing.map((s) => SOWService.parseSowNumber((s as { sowNumber?: string }).sowNumber)).filter((n): n is number => n !== null);
    let next = (numbers.length ? Math.max(...numbers) : 0) + 1;

    // Defensive: legacy rows whose number does not parse are invisible above, so
    // step past anything already taken rather than colliding on the unique index.
    const taken = new Set(existing.map((s) => (s as { sowNumber?: string }).sowNumber));
    while (taken.has(SOWService.formatSowNumber(next))) next += 1;

    return SOWService.formatSowNumber(next);
  }

  /**
   * Validate SOW data
   */
  private validateSOWData(input: CreateSOWInput | UpdateSOWInput): void {
    // Validate scope of work
    if ('scopeOfWork' in input && input.scopeOfWork && input.scopeOfWork.length === 0) {
      throw new BadRequestException('scopeOfWork cannot be empty');
    }

    // Validate deliverables
    if ('deliverables' in input && input.deliverables && input.deliverables.length === 0) {
      throw new BadRequestException('deliverables cannot be empty');
    }

    // Validate services
    if ('services' in input && input.services && input.services.length === 0) {
      throw new BadRequestException('services cannot be empty');
    }

    // Validate timeline
    if ('timeline' in input && input.timeline) {
      const { startDate, endDate } = input.timeline;
      if (startDate && endDate && new Date(endDate) <= new Date(startDate)) {
        throw new BadRequestException('endDate must be after startDate');
      }
    }

    // Validate pricing
    if ('pricing' in input && input.pricing) {
      const { baseCost, adjustments, totalCost } = input.pricing;

      if (baseCost !== undefined && baseCost < 0) {
        throw new BadRequestException('baseCost cannot be negative');
      }

      if (totalCost !== undefined && totalCost < 0) {
        throw new BadRequestException('totalCost cannot be negative');
      }

      // Calculate expected total cost
      if (baseCost !== undefined && adjustments && totalCost !== undefined) {
        const adjustmentsTotal = adjustments.reduce((sum, adj) => {
          if (adj.type === 'DISCOUNT') {
            return sum - adj.amount;
          } else if (adj.type === 'ADDITIONAL_COST') {
            return sum + adj.amount;
          }
          return sum;
        }, 0);

        const expectedTotal = baseCost + adjustmentsTotal;
        // Allow small floating point differences (0.01)
        if (Math.abs(expectedTotal - totalCost) > 0.01) {
          throw new BadRequestException(`totalCost (${totalCost}) does not match baseCost (${baseCost}) + adjustments (${adjustmentsTotal})`);
        }
      }
    }
  }

  /**
   * Transform service input to SOWService format
   */
  private async transformServices(services: CreateSOWInput['services'], customerCategory?: CustomerCategory): Promise<SOW['services']> {
    return Promise.all(
      services.map(async (service) => {
        const serviceRecord = await this.dampLabServices.findOne(service.id);
        if (!serviceRecord || serviceRecord.isDeleted === true) {
          throw new NotFoundException(`Service with ID ${service.id} not found`);
        }
        // Two fallbacks, because callers hold two different figures. `unitCost` is
        // a unit price and goes in as one. `cost` off the sync path is a workflow
        // node's line total, multiplier already applied — handing that to the unit
        // position is what billed a catalogue-priceless service `unit x N x N`, so
        // it goes in as what it is and is divided back down.
        const { unitCost, multiplier, cost, details } = calculateServiceCostBreakdown(serviceRecord, service.formData, service.unitCost, customerCategory, {
          fallbackLineCost: service.cost
        });
        const runCount = extractRunCount(service.formData);
        return {
          _id: service.id,
          serviceId: service.id,
          ...(service.nodeId ? { nodeId: String(service.nodeId) } : {}),
          name: service.name,
          description: equipmentLineDescription(service.description, service.formData),
          cost,
          unitCost,
          multiplier,
          category: service.category,
          runCount,
          pricingDetails: details
        };
      })
    );
  }

  /**
   * What the document contracts for. Equipment-use lines are excluded: their
   * figure is an estimate the lab does not bill, so including it here would put
   * an hours-times-weeks projection into the customer's total and then charge
   * the actual hours on top of it.
   */
  private calculateBaseCost(services: SOW['services']): number {
    return sumLineCosts(splitContractedLines(services).contracted);
  }

  /** The other half of the same split, stated on the document but in no total. */
  private calculateEstimatedEquipmentCost(services: SOW['services']): number {
    return sumLineCosts(splitContractedLines(services).equipment);
  }

  private calculateAdjustmentsTotal(adjustments: SOW['pricing']['adjustments']): number {
    return adjustments.reduce((sum, adj) => {
      if (adj.type === 'DISCOUNT') {
        return sum - adj.amount;
      } else if (adj.type === 'ADDITIONAL_COST') {
        return sum + adj.amount;
      }
      return sum;
    }, 0);
  }

  private calculateTotalCost(baseCost: number, adjustments: SOW['pricing']['adjustments']): number {
    return baseCost + this.calculateAdjustmentsTotal(adjustments);
  }

  private validatePricingConsistency(pricing: CreateSOWInput['pricing'] | UpdateSOWInput['pricing'] | undefined, baseCost: number, totalCost: number): void {
    if (!pricing) return;
    if (pricing.baseCost !== undefined && Math.abs(pricing.baseCost - baseCost) > 0.01) {
      throw new BadRequestException(`baseCost (${pricing.baseCost}) does not match calculated baseCost (${baseCost})`);
    }
    if (pricing.totalCost !== undefined && Math.abs(pricing.totalCost - totalCost) > 0.01) {
      throw new BadRequestException(`totalCost (${pricing.totalCost}) does not match calculated totalCost (${totalCost})`);
    }
  }

  /**
   * Transform pricing adjustments
   */
  private transformPricingAdjustments(adjustments: CreateSOWInput['pricing']['adjustments']): SOW['pricing']['adjustments'] {
    return adjustments.map((adj) => ({
      _id: adj.type + '-' + Date.now() + '-' + Math.random(),
      type: adj.type,
      description: adj.description,
      // The client's `amount` is never trusted where it can be derived: a caller
      // that sends a unit amount gets the product, computed here.
      amount: adjustmentAmount(adj),
      unitAmount: adj.unitAmount == null ? undefined : Number(adj.unitAmount),
      multiplier: adj.unitAmount == null ? undefined : adjustmentMultiplier(adj),
      category: adj.category,
      reason: adj.reason
    }));
  }

  /**
   * The SOW service lines a job's workflows currently imply, in node order.
   *
   * The single source of service-line figures: the workflow sync writes these
   * onto the SOW, and the accept-before-send gate fingerprints them to decide
   * whether the spec still matches what staff accepted. Lives here rather than
   * on JobResolver because both of those callers need it and neither owns it.
   *
   * Stored name, description and category carry over by node id. A core written
   * before node ids existed falls back to position. In a partly linked core (a
   * save links only the steps it is certain of), an id-less stored line goes to
   * the next step of its own service, and a line that carries an id is never
   * taken by position.
   */
  async collectSowServiceInputs(job: Job, existingServices: any[] = []): Promise<any[]> {
    const orderedNodes: any[] = [];
    for (const workflowId of job.workflows ?? []) {
      const workflow = await this.workflowService.findById(String(workflowId));
      if (!workflow) continue;

      const nodeIds = (workflow.nodes ?? []).map((n: any) => String(n));
      if (!nodeIds.length) continue;

      const nodes = await this.workflowNodeService.getByIDs(nodeIds);
      const byId = new Map(nodes.map((n: any) => [String(n._id), n]));

      for (const nodeId of nodeIds) {
        const node = byId.get(nodeId);
        if (node) orderedNodes.push(node);
      }
    }

    // Where each node's stored name, description and category come from.
    const anyIds = existingServices.some((s) => s?.nodeId != null);
    const byNode = new Map<string, any>();
    const unlinked = new Map<string, any[]>();
    if (anyIds) {
      for (const s of existingServices) {
        if (s?.nodeId != null) {
          byNode.set(String(s.nodeId), s);
        } else if (s) {
          const key = String(s.serviceId ?? s._id ?? '');
          unlinked.set(key, [...(unlinked.get(key) ?? []), s]);
        }
      }
    }

    return orderedNodes.map((node: any, idx: number) => {
      const serviceId = String(node.service?._id ?? node.service);
      const existing = anyIds ? byNode.get(String(node._id)) ?? unlinked.get(serviceId)?.shift() : existingServices[idx];

      return {
        id: serviceId,
        nodeId: String(node._id),
        name: existing?.name ?? node.label ?? 'Service',
        description: existing?.description ?? node.label ?? 'Service',
        // A line total, and only that. `node.price` is what calculateServiceCost
        // returned for the node — unit price times multiplier — so naming it
        // `unitCost` as well made transformServices multiply it a second time
        // whenever the service record had no price of its own to prefer.
        //
        // The job's node price always wins. The stored SOW figure used to be
        // preferred, which was correct while the SOW editor could override a
        // unit price — but it also meant a workflow edit that should reprice a
        // line silently didn't, leaving a stale figure on the document forever.
        // Service lines are no longer document-editable, so there is nothing on
        // the SOW side worth preserving here.
        cost: node.price ?? 0,
        category: existing?.category ?? 'molecular-biology',
        formData: node.formData ?? []
      };
    });
  }

  /**
   * The job's billing fingerprint: what the accept-before-send gate compares.
   *
   * Deliberately derived from the job's own workflows (collectSowServiceInputs)
   * rather than from sow.services, for two reasons. Acceptance usually happens
   * before a SOW exists, so there is nothing on the document side to read; and
   * both sides of the comparison have to be computed the same way or every
   * check would report drift that isn't there.
   *
   * Consequence, intended: an admin catalogue price edit moves what
   * transformServices writes onto the SOW but moves neither node.price nor the
   * category, so it does not re-lock the send. The document's own staleness
   * signal covers that case.
   */
  async jobBillingFingerprint(job: Job): Promise<string> {
    const services = await this.collectSowServiceInputs(job);
    return SowVersionService.jobBillingFingerprint(
      // `multiplier` is left out rather than recomputed: node.price is already
      // unitCost x multiplier (calculateServiceCost returns the breakdown's
      // `cost`, and the multiplier includes __runCount), so a run-count or
      // sample-count change moves the figure below on its own. Both sides of the
      // gate's comparison run through here, so omitting it cannot cause drift.
      // `unitCost` is fed the line total deliberately, and must keep being fed it.
      // collectSowServiceInputs used to set unitCost = cost = node.price, so every
      // fingerprint already stamped on an accepted job encodes the total twice.
      // Sending anything else here — including nothing — changes the string and
      // makes every in-flight accepted job report drift it does not have, which
      // would lock its SOW from being sent.
      services.map((s) => ({ serviceId: String(s.id), name: s.name, cost: Number(s.cost) || 0, unitCost: Number(s.cost) || 0, multiplier: undefined })),
      (job as any).customerCategory ?? null
    );
  }

  /**
   * Rewrites this job's SOW billing core from the live workflow graph.
   *
   * The parent `sow.services` is a working copy of the job, not a version.
   * Versions stay frozen: this flags `documentStale` so staff Recalculate and
   * Save a new draft rather than mutating a snapshot that may already be sent,
   * signed, or finalized. No-op when the job has no SOW, which is most jobs
   * being edited.
   */
  async syncServicesFromJobWorkflows(jobId: string): Promise<void> {
    const job = await this.jobService.findById(jobId);
    if (!job) return;

    const existingSow = await this.findByJobId(jobId);
    if (!existingSow) return;

    const servicesInput = await this.collectSowServiceInputs(job, existingSow.services ?? []);
    if (servicesInput.length === 0) return;

    const updateInput: UpdateSOWInput = { services: servicesInput } as any;
    await this.update(String(existingSow._id), updateInput);

    await this.sowVersionService.refreshDocumentStale(String(existingSow._id));
  }

  /**
   * The service lines an invoice for this SOW bills, in order.
   *
   * One definition, because there used to be two: `createForJob` billed the
   * version in force while the staff invoice dialog listed `sow.services`, the
   * live billing core the workflow sync overwrites on every spec change. Those
   * two disagreeing is not hypothetical — it is exactly what `documentStale`
   * flags — so staff could tick lines from one array and bill from another.
   * Positional selection makes that divergence a mis-bill rather than a
   * cosmetic difference, so the list and the billing now come from here.
   *
   * The version in force is preferred because it is what the customer agreed
   * to. A SOW with no active version at all (legacy, pre-versioning) falls back
   * to the billing core, normalized through deriveInputs so both branches
   * return the same shape.
   */
  async billableServiceLines(sow: SOW): Promise<SowVersionInputs['services']> {
    const active = await this.sowVersionService.getActiveVersion(String((sow as any)._id));
    if (active?.inputs?.services?.length) return active.inputs.services;
    return SowVersionService.deriveInputs(sow, null).services;
  }

  /**
   * The service lines this job implies *right now*, priced from the catalog as it
   * currently stands — without writing anything.
   *
   * This is what the Fee Schedule's Recalculate pulls, and it deliberately does
   * not read `sow.services`. That stored core is only rewritten by
   * `syncServicesFromJobWorkflows`, which fires on a workflow edit or a category
   * change — never when someone corrects a price in the catalog. So a price the
   * lab had fixed could not be pulled into the document at all: Recalculate
   * refreshed the document from a copy that was itself stale.
   *
   * Cost is the same traversal `jobBillingFingerprint` already performs on this
   * request (see the contract gate), so this adds no new class of work to a SOW
   * read.
   *
   * Falls back to the stored core rather than throwing: `transformServices`
   * rejects a service that has since been deleted from the catalog, and a
   * document must still render for a job whose catalog moved underneath it.
   */
  async liveServiceLines(sow: SOW): Promise<SOW['services']> {
    const stored = sow.services ?? [];
    try {
      const job = await this.getJobForSow(sow);
      if (!job) return stored;

      const inputs = await this.collectSowServiceInputs(job, stored);
      if (inputs.length === 0) return stored;

      return applyLineOverrides(await this.transformServices(inputs, (job as any).customerCategory), (sow.pricing as any)?.lineOverrides ?? []);
    } catch (error) {
      this.logger.warn(`Could not price live service lines for SOW ${String((sow as any)._id)}; falling back to the stored billing core`, error instanceof Error ? error.stack : error);
      return stored;
    }
  }

  /**
   * A1. The job's steps as (serviceId, nodeId), in node order, priced from
   * nothing. Unlike `liveServiceLines` this neither reprices nor falls back to
   * the id-less stored core: it is the set a save links old lines against.
   * [] when the job cannot be read, because a save must not fail for want of a link.
   */
  async jobStepIds(sow: Pick<SOW, 'jobId'>): Promise<JobStep[]> {
    try {
      const job = await this.getJobForSow(sow);
      if (!job) return [];
      const inputs = await this.collectSowServiceInputs(job);
      return inputs.map((s) => ({ serviceId: String(s.id), nodeId: String(s.nodeId) }));
    } catch (error) {
      this.logger.warn(`Could not read the job steps for SOW with job ${String((sow as any)?.jobId)}; no lines will be linked`, error instanceof Error ? error.stack : error);
      return [];
    }
  }

  /**
   * A1. Writes the step ids `linkLineNodeIds` can give the stored lines, and
   * only that, one `services.<i>.nodeId` at a time under a filter that the lines
   * are still as read. Returns whether it wrote. The write is safe because it adds a
   * key that neither fingerprint reads and changes no figure; `updatedAt` is
   * left alone, since a link is not an edit.
   */
  async linkServiceNodeIds(sowId: string, steps: readonly JobStep[]): Promise<boolean> {
    if (steps.length === 0) return false;
    const sow = await this.sowModel.findById(sowId).exec();
    if (!sow) throw new NotFoundException(`SOW with ID ${sowId} not found`);
    const before = (sow.services ?? []) as any[];
    const linked = linkLineNodeIds(before, steps);
    if (linked.every((line, i) => line === before[i])) return false;
    // Sets only `services.<i>.nodeId` for the lines the link changed, and only while each
    // is still the line that was read (same service) and still has no id. A job sync that
    // lands between the read and this write has already written its own ids, so a miss
    // writes nothing and is not retried.
    const $set: Record<string, string> = {};
    const filter: Record<string, unknown> = { _id: sowId };
    linked.forEach((line, i) => {
      if (line === before[i]) return;
      const field = before[i].serviceId != null ? 'serviceId' : '_id';
      filter[`services.${i}.${field}`] = before[i][field];
      filter[`services.${i}.nodeId`] = null;
      $set[`services.${i}.nodeId`] = String(line.nodeId);
    });
    const written = await this.sowModel.findOneAndUpdate(filter, { $set }).exec();
    return written != null;
  }

  /**
   * Cancels the SOW attached to a job the client just cancelled, if there is one
   * still standing.
   *
   * Exposed here rather than having JobReviewService reach for SowVersionService
   * directly: that service already takes SOWService through a forwardRef, and a
   * second cross-module dependency would deepen the cycle for one call.
   *
   * A missing or already-cancelled SOW is not an error — cancelling a job that
   * never got a document is ordinary, and the cascade has to be replayable.
   */
  async cancelForCancelledJob(jobId: string, note: string | undefined, author: { sub: string; name: string }): Promise<void> {
    const sow = await this.findByJobId(jobId);
    if (!sow || sow.status === SOWStatus.CANCELLED) return;
    await this.sowVersionService.cancel(String(sow._id), note, author, { byCustomer: true });
  }

  /**
   * The job a SOW belongs to, or null. Callers need it for the customer category
   * (which drives pricing) and the display job id shown on the document.
   */
  async getJobForSow(sow: Pick<SOW, 'jobId'>): Promise<Job | null> {
    if (!sow?.jobId) return null;
    return this.jobService.findById(String(sow.jobId));
  }

  /**
   * Writes the adjustments and line prices a staff member changed in the SOW
   * editor back to the billing core, then recomputes the totals.
   *
   * Service lines still come from the job spec — the thing the customer proposed
   * and the lab accepted — via transformServices on the workflow sync path. But
   * the SOW may price a line itself through `pricing.lineOverrides`, and this
   * method is where that list is written and applied. It writes only what the
   * save changed: `services` only when applying the list moved at least one
   * line, and `pricing.lineOverrides` only when the kept list differs from the
   * stored one (ignoring order; an absent stored list equals []). An
   * adjustments-only save, or one that repeats the stored prices, leaves the
   * lines alone, so a sync cannot be clobbered mid-edit.
   *
   * A sent list keeps only the overrides whose node is on the document (an
   * override for a step that left the job is dropped silently). Callers pass
   * already-normalised lists; the stored list is kept sorted by node id.
   *
   * baseCost and totalCost are derived here, only from the lines the SOW holds.
   *
   * Returns the updated SOW and whether `services` was written, so a caller
   * that must undo the write restores the lines only when it changed them.
   */
  async applyDocumentBilling(sowId: string, changes: { adjustments?: CreateSOWInput['pricing']['adjustments']; lineOverrides?: LineOverride[] }): Promise<{ sow: SOW; wroteServices: boolean }> {
    const sow = await this.sowModel.findById(sowId).exec();
    if (!sow) throw new NotFoundException(`SOW with ID ${sowId} not found`);

    let services = sow.services ?? [];
    let writeServices = false;
    let lineOverrides: LineOverride[] | undefined;
    if (changes.lineOverrides) {
      const kept = overridesOnLines(changes.lineOverrides, services as any).sort(byNodeId);
      // applyLineOverrides hands back a line it did not change by reference, so a save
      // that moves no price writes no lines, and cannot overwrite a sync that landed
      // since the read above.
      const priced = applyLineOverrides(services as any[], kept) as typeof services;
      if (priced.some((line, i) => line !== services[i])) {
        services = priced;
        writeServices = true;
      }
      // Stamped only when the list differs from the stored one (order and an absent list aside),
      // so a legacy SOW is not given `lineOverrides: []` by a save that touches no price.
      if (!sameLineOverrides(kept, (sow.pricing as any)?.lineOverrides)) lineOverrides = kept;
    }
    const adjustments = changes.adjustments ? this.transformPricingAdjustments(changes.adjustments) : sow.pricing?.adjustments ?? [];

    const baseCost = this.calculateBaseCost(services);
    const totalCost = this.calculateTotalCost(baseCost, adjustments);
    const estimatedEquipmentCost = this.calculateEstimatedEquipmentCost(services);

    const $set: Record<string, unknown> = {
      pricing: { ...(sow.pricing ?? {}), baseCost, adjustments, totalCost, estimatedEquipmentCost, ...(lineOverrides ? { lineOverrides } : {}) },
      updatedAt: new Date()
    };
    if (writeServices) $set.services = services;

    const updated = await this.sowModel.findByIdAndUpdate(sowId, { $set }, { new: true }).exec();

    if (!updated) throw new NotFoundException(`SOW with ID ${sowId} not found`);
    return { sow: updated, wroteServices: writeServices };
  }

  /**
   * Puts a previously captured billing core back.
   *
   * Compensation for `applyDocumentBilling`, which a save performs before it
   * knows whether its version row will win the parent-pointer CAS. A lost race
   * would otherwise leave the document billing figures that no version records.
   */
  async restoreDocumentBilling(sowId: string, pricing: SOW['pricing'], services?: SOW['services']): Promise<void> {
    // `services` is restored alongside `pricing` because a Fee Schedule refresh
    // re-syncs the billing core, which rewrites both. Putting only the pricing
    // back would leave repriced service lines that no version accounts for —
    // exactly the permanently-stale document this rollback exists to prevent.
    const $set: Record<string, unknown> = { pricing, updatedAt: new Date() };
    if (services !== undefined) $set.services = services;
    await this.sowModel.findByIdAndUpdate(sowId, { $set }).exec();
  }

  /**
   * Opening scope-of-work lines: one per distinct service on the job.
   *
   * These are a starting point, not a finished document — every line is editable
   * in the SOW editor. What matters is that a newly generated SOW is never empty,
   * because `validateSOWData` rejects an empty scope outright.
   */
  private static buildScopeOfWork(services: CreateSOWInput['services']): string[] {
    const counts = new Map<string, { name: string; count: number }>();
    for (const service of services) {
      const entry = counts.get(service.id);
      if (entry) entry.count += 1;
      else counts.set(service.id, { name: service.name, count: 1 });
    }

    const lines = [...counts.values()].map(({ name, count }) => (count > 1 ? `Perform ${name} (${count} instances)` : `Perform ${name}`));
    return lines.length ? lines : ['Perform molecular biology services as specified in the workflow'];
  }

  /**
   * Opening deliverables, taken from each service record's own `deliverables`.
   *
   * Most seeded services carry none, hence the fallback: an empty array would
   * fail validation and turn "Generate SOW" into an error message.
   */
  private async buildDeliverables(services: CreateSOWInput['services']): Promise<string[]> {
    const deliverables = new Set<string>();

    for (const id of new Set(services.map((s) => s.id))) {
      const record = await this.dampLabServices.findOne(id);
      for (const deliverable of (record as { deliverables?: string[] } | null)?.deliverables ?? []) {
        if (typeof deliverable === 'string' && deliverable.trim()) deliverables.add(deliverable.trim());
      }
    }

    if (deliverables.size === 0) {
      deliverables.add('Completed molecular biology services as specified');
      deliverables.add('Quality control results');
    }

    return [...deliverables];
  }

  /**
   * Create the first SOW for a job, deriving everything from the job itself.
   *
   * This is what "Generate SOW" calls. The old flow built the whole payload in the
   * browser and posted it; the document text now comes from the server, so the
   * client sends nothing but the job id and the server decides what the opening
   * draft says.
   *
   * Idempotent: a job that already has a SOW gets that SOW back rather than an
   * error, so a double click cannot produce a failure the staff member has to
   * interpret. The first draft's periods come from the job's Equipment Use dates
   * (`equipmentSeedPeriods`); an existing SOW is returned untouched.
   *
   * `services` comes from the caller because walking the job's workflows down to
   * their nodes belongs to the workflow layer, not here. Each entry must carry the
   * node's `formData` — that is what the price multiplier is read from, and
   * dropping it silently reprices a 70-run job as a single run.
   */
  async createForJob(jobId: string, services: CreateSOWInput['services'], createdBy: string): Promise<SOW> {
    const existing = await this.sowModel.findOne({ jobId }).exec();
    if (existing) return existing;

    const job = await this.jobService.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }

    if (!services.length) {
      throw new BadRequestException('This job has no services yet, so there is nothing to put in a Statement of Work. Add a workflow to the job first.');
    }

    // The opening Period of Performance: the client's own Equipment Use dates
    // when the job has any, otherwise today for 14 days. `today` is a calendar
    // day, not the moment of creation — a raw instant would put a SOW created in
    // the Boston evening on tomorrow's date.
    const periods = equipmentSeedPeriods(services, labCalendarDay());
    // Never null: equipmentSeedPeriods always returns at least one period. The
    // span is inclusive, so the end date is the last day of work (F1).
    const span = periodOfPerformanceSpan(periods)!;

    const input: CreateSOWInput = {
      jobId,
      // sowTitle is deliberately absent: the field calculator supplies the default
      // title, and a second copy of that string here is exactly the divergence the
      // document rewrite exists to prevent.
      // A client staff submitted for by email alone may have neither name yet;
      // their address identifies them, the job's own name never did.
      clientName: (job as any).clientDisplayName || job.username || (job as any).clientEmail || job.email || 'Client',
      // clientEmail before email, for the same reason clientDisplayName comes
      // before username above: on a staff-submitted job both `email` and
      // `username` describe the technician, not the customer the SOW is for.
      clientEmail: (job as any).clientEmail || job.email,
      clientInstitution: job.institute,
      // Deliberately not job.institute: a job has no address field, and copying
      // the institute here printed it twice in the parties block.
      clientAddress: undefined,
      scopeOfWork: SOWService.buildScopeOfWork(services),
      deliverables: await this.buildDeliverables(services),
      services,
      timeline: { startDate: span.start, endDate: span.end, duration: `${span.days} days` },
      resources: { projectManager: '', projectLead: '' },
      // baseCost and totalCost are left out on purpose: `create` computes both from
      // the service records and only validates figures the caller actually supplied.
      pricing: { adjustments: [] },
      additionalInformation: '',
      createdBy,
      status: SOWStatus.DRAFT
    };

    try {
      return await this.create(input, { periods });
    } catch (error) {
      // Two clicks on Generate race the `findOne` at the top of this method:
      // both see no SOW, both build one, and the unique index on jobId lets
      // exactly one through. The loser should end up where a single click would
      // have left it — holding the job's SOW — rather than looking at a failure
      // for work that did in fact get done.
      const raced = await this.sowModel.findOne({ jobId }).exec();
      if (raced) return raced;
      throw error;
    }
  }

  /**
   * Create a new SOW
   */
  async create(createSOWInput: CreateSOWInput, opts: { periods?: SowPeriod[] } = {}): Promise<SOW> {
    // Validate job exists
    const job = await this.jobService.findById(createSOWInput.jobId);
    if (!job) {
      throw new NotFoundException(`Job with ID ${createSOWInput.jobId} not found`);
    }

    // Check if job already has a SOW
    const existingSOW = await this.sowModel.findOne({ jobId: createSOWInput.jobId }).exec();
    if (existingSOW) {
      throw new BadRequestException(`Job ${createSOWInput.jobId} already has a SOW`);
    }

    // Validate input data
    this.validateSOWData(createSOWInput);

    // Always assign on the server; ignore any client-provided sowNumber.
    let sowNumber = await this.resolveSowNumberForNewSow(job);

    // Transform services
    const services = await this.transformServices(createSOWInput.services, (job as any).customerCategory);

    // Transform pricing adjustments
    const adjustments = this.transformPricingAdjustments(createSOWInput.pricing.adjustments ?? []);
    const baseCost = this.calculateBaseCost(services);
    const totalCost = this.calculateTotalCost(baseCost, adjustments);
    const estimatedEquipmentCost = this.calculateEstimatedEquipmentCost(services);
    this.validatePricingConsistency(createSOWInput.pricing, baseCost, totalCost);

    // Create SOW document
    const sowData = {
      sowNumber,
      date: createSOWInput.date || new Date(),
      job: job._id,
      jobId: job._id.toString(),
      jobName: job.name,
      sowTitle: createSOWInput.sowTitle,
      clientName: createSOWInput.clientName,
      clientEmail: createSOWInput.clientEmail,
      clientInstitution: createSOWInput.clientInstitution,
      clientAddress: createSOWInput.clientAddress,
      scopeOfWork: createSOWInput.scopeOfWork,
      deliverables: createSOWInput.deliverables,
      services,
      timeline: createSOWInput.timeline,
      resources: createSOWInput.resources,
      // `discount` is deliberately not written. It is a dead field (see SOWDiscount)
      // and a new SOW should not acquire one; the mechanism that works is a
      // DISCOUNT entry in `adjustments`. The input still accepts it, for one
      // deprecation release, and now ignores it.
      pricing: {
        baseCost,
        adjustments,
        totalCost,
        estimatedEquipmentCost
      },
      terms: createSOWInput.terms,
      additionalInformation: createSOWInput.additionalInformation,
      createdBy: createSOWInput.createdBy,
      status: createSOWInput.status || SOWStatus.DRAFT,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    // Both checks above — "does this job have a SOW" and "is this number taken" —
    // are reads followed by a write, so two callers can pass them at the same
    // moment and disagree only at the insert. The unique indexes are what
    // actually settle it, which makes this the one place either race is visible.
    //
    // A taken sowNumber just means someone else got that number: allocate the
    // next one and try again. A taken jobId means the job already has its SOW,
    // which is the same condition the check at the top of this method reports,
    // so it is reported the same way.
    let sow: SOWDocument | undefined;
    for (let attempt = 1; ; attempt++) {
      try {
        sow = await this.sowModel.create({ ...sowData, sowNumber });
        break;
      } catch (error) {
        if (SOWService.isDuplicateKeyError(error, 'jobId')) {
          throw new BadRequestException(`Job ${createSOWInput.jobId} already has a SOW`);
        }
        if (!SOWService.isDuplicateKeyError(error, 'sowNumber') || attempt >= SOWService.SOW_NUMBER_ATTEMPTS) throw error;
        this.logger.warn(`SOW number ${sowNumber} was taken while creating a SOW for job ${createSOWInput.jobId}; allocating another (attempt ${attempt}).`);
        sowNumber = await this.generateSOWNumber();
      }
    }

    // Every SOW owns a document from the moment it exists, so the editor and the
    // customer view never have to cope with a SOW that has no version. Nothing
    // above this line writes anything, so a create that lost either race leaves
    // no half-built SOW behind.
    await this.sowVersionService.createInitialVersion(sow, job as any, createSOWInput.createdBy, { periods: opts.periods });
    // Re-read: creating the version sets the version pointers with a separate
    // update, so the document created above still reports currentVersionNumber 0.
    return (await this.sowModel.findById(sow._id).exec()) ?? sow;
  }

  /**
   * Update an existing SOW
   */
  async update(id: string, updateSOWInput: UpdateSOWInput): Promise<SOW> {
    const sow = await this.sowModel.findById(id).exec();
    if (!sow) {
      throw new NotFoundException(`SOW with ID ${id} not found`);
    }
    const job = await this.jobService.findById(sow.jobId);

    // Validate input data
    this.validateSOWData(updateSOWInput);

    // Transform services if provided
    let services = sow.services;
    if (updateSOWInput.services) {
      let rebuilt = await this.transformServices(updateSOWInput.services, (job as any)?.customerCategory);
      // Lines that arrive over the API carry no step id (`SOWServiceInput.nodeId` is not
      // a GraphQL field), so the SOW's line prices would find nothing to match. Give
      // them ids first. The job sync builds its lines with ids already and never gets here.
      if (rebuilt.some((line: any) => !line.nodeId)) {
        const steps = await this.jobStepIds(sow);
        const sameSequence = steps.length === rebuilt.length && rebuilt.every((line: any, i: number) => String(line.serviceId ?? line._id ?? '') === steps[i].serviceId);
        rebuilt = sameSequence ? rebuilt.map((line: any, i: number) => (line.nodeId ? line : { ...line, nodeId: steps[i].nodeId })) : linkLineNodeIds(rebuilt, steps);
      }
      services = applyLineOverrides(rebuilt, (sow.pricing as any)?.lineOverrides ?? []);
    }

    // Transform pricing adjustments if provided
    let adjustments = sow.pricing.adjustments;
    if (updateSOWInput.pricing?.adjustments) {
      adjustments = this.transformPricingAdjustments(updateSOWInput.pricing.adjustments);
    }

    // Build update object
    const updateData: any = {
      updatedAt: new Date()
    };

    // sowNumber is never updated from the API (server-assigned at create).
    if (updateSOWInput.date !== undefined) updateData.date = updateSOWInput.date;
    if (updateSOWInput.sowTitle !== undefined) updateData.sowTitle = updateSOWInput.sowTitle;
    if (updateSOWInput.clientName !== undefined) updateData.clientName = updateSOWInput.clientName;
    if (updateSOWInput.clientEmail !== undefined) updateData.clientEmail = updateSOWInput.clientEmail;
    if (updateSOWInput.clientInstitution !== undefined) updateData.clientInstitution = updateSOWInput.clientInstitution;
    if (updateSOWInput.clientAddress !== undefined) updateData.clientAddress = updateSOWInput.clientAddress;
    if (updateSOWInput.scopeOfWork !== undefined) updateData.scopeOfWork = updateSOWInput.scopeOfWork;
    if (updateSOWInput.deliverables !== undefined) updateData.deliverables = updateSOWInput.deliverables;
    if (updateSOWInput.services !== undefined) updateData.services = services;
    if (updateSOWInput.timeline !== undefined) updateData.timeline = updateSOWInput.timeline;
    if (updateSOWInput.resources !== undefined) updateData.resources = updateSOWInput.resources;
    const shouldUpdatePricing = updateSOWInput.services !== undefined || updateSOWInput.pricing !== undefined;
    if (shouldUpdatePricing) {
      const baseCost = this.calculateBaseCost(services);
      const totalCost = this.calculateTotalCost(baseCost, adjustments);
      this.validatePricingConsistency(updateSOWInput.pricing, baseCost, totalCost);
      // Merges onto the stored pricing instead of re-listing its fields. The
      // assignment REPLACES the whole pricing object, so a field left out would be
      // erased on the next unrelated pricing edit: a legacy document's stored
      // `discount` (carried forward, any new one from the input ignored, so the
      // deprecation stays non-destructive) and the SOW's `lineOverrides` (design
      // §3: the list must survive every sync, or the next job change would
      // silently reprice the lines the lab edited) among them.
      updateData.pricing = {
        ...(sow.pricing ?? {}),
        baseCost,
        adjustments,
        totalCost,
        estimatedEquipmentCost: this.calculateEstimatedEquipmentCost(services)
      };
    }
    if (updateSOWInput.terms !== undefined) updateData.terms = updateSOWInput.terms;
    if (updateSOWInput.additionalInformation !== undefined) updateData.additionalInformation = updateSOWInput.additionalInformation;

    const updatedSOW = await this.sowModel.findByIdAndUpdate(id, { $set: updateData }, { new: true }).exec();
    if (!updatedSOW) {
      throw new NotFoundException(`SOW with ID ${id} not found`);
    }

    return updatedSOW;
  }

  /**
   * Delete a SOW
   */
  async delete(id: string): Promise<boolean> {
    const result = await this.sowModel.findByIdAndDelete(id).exec();
    return !!result;
  }

  /**
   * Find SOW by ID
   */
  async findById(id: string): Promise<SOW | null> {
    return this.sowModel.findById(id).exec();
  }

  /**
   * Find SOW by job ID
   */
  async findByJobId(jobId: string): Promise<SOW | null> {
    return this.sowModel.findOne({ jobId }).exec();
  }

  /**
   * Of these jobs, the ones whose SOW the customer has signed.
   *
   * One query for the whole set rather than `findByJobId` per job: the caller is
   * the lab monitor gate, which runs behind polling boards. `jobId` is indexed
   * (`SOWSchema.index({ jobId: 1 })`).
   *
   * FINAL counts alongside SIGNED. `SIGNED` means the client has signed and staff
   * have yet to countersign; countersigning moves it to FINAL, so treating SIGNED
   * as the only signed state would drop a job off the boards at the moment its
   * paperwork completed.
   */
  async findSignedJobIds(jobIds: string[]): Promise<string[]> {
    if (jobIds.length === 0) return [];
    const signed = await this.sowModel
      .find({ jobId: { $in: jobIds }, status: { $in: [SOWStatus.SIGNED, SOWStatus.FINAL] } })
      .select('jobId')
      .lean()
      .exec();
    return signed.map((sow) => sow.jobId);
  }

  /**
   * Find SOWs by status
   */
  async findByStatus(status: SOWStatus): Promise<SOW[]> {
    return this.sowModel.find({ status }).sort({ createdAt: -1 }).exec();
  }

  /**
   * Find all SOWs
   */
  async findAll(): Promise<SOW[]> {
    return this.sowModel.find({}).sort({ createdAt: -1 }).exec();
  }

  /** Max size for signatureDataUrl in bytes (500 KB). Base64 increases size ~4/3, so we limit string length. */
  private static readonly SIGNATURE_DATA_URL_MAX_BYTES = 500 * 1024;

  /**
   * Upsert SOW for a job (create or update if exists)
   */
  async upsertForJob(jobId: string, createSOWInput: CreateSOWInput): Promise<SOW> {
    const existingSOW = await this.findByJobId(jobId);
    const previousLeadId = existingSOW?.resources?.projectLeadId;

    let result: SOW;
    if (existingSOW) {
      // Update existing SOW (do not pass sowNumber — it stays server-assigned)
      const updateInput: UpdateSOWInput = {
        date: createSOWInput.date,
        sowTitle: createSOWInput.sowTitle,
        clientName: createSOWInput.clientName,
        clientEmail: createSOWInput.clientEmail,
        clientInstitution: createSOWInput.clientInstitution,
        clientAddress: createSOWInput.clientAddress,
        scopeOfWork: createSOWInput.scopeOfWork,
        deliverables: createSOWInput.deliverables,
        services: createSOWInput.services,
        timeline: createSOWInput.timeline,
        resources: createSOWInput.resources,
        pricing: createSOWInput.pricing,
        terms: createSOWInput.terms,
        additionalInformation: createSOWInput.additionalInformation
        // status is not forwarded: the version state machine owns it.
      };
      result = await this.update(existingSOW._id, updateInput);
    } else {
      // Create new SOW
      result = await this.create(createSOWInput);
    }

    // Auto-assign the Project Lead to unassigned workflow nodes
    await this.autoAssignProjectLead(jobId, createSOWInput.resources?.projectLeadId, createSOWInput.resources?.projectLead, previousLeadId);

    return result;
  }

  /**
   * Auto-assign the Project Lead to workflow nodes on a job.
   * Only assigns nodes that have no assignee or that were assigned to the previous lead.
   */
  async autoAssignProjectLead(jobId: string, projectLeadId?: string, projectLeadName?: string, previousLeadId?: string): Promise<void> {
    if (!projectLeadId || !projectLeadName) return;

    try {
      const job = await this.jobService.findById(jobId);
      if (!job?.workflows?.length) return;

      for (const workflowId of job.workflows) {
        const workflow = await this.workflowService.findById(String(workflowId));
        if (!workflow?.nodes?.length) continue;

        const nodeIds = workflow.nodes.map((n: any) => String(n));
        const nodes = await this.workflowNodeService.getByIDs(nodeIds);

        for (const node of nodes) {
          const currentAssignee = node.assigneeId;
          // Assign if: no assignee, or previously assigned to the old lead
          if (!currentAssignee || (previousLeadId && currentAssignee === previousLeadId)) {
            await this.workflowNodeService.updateAssignee(node, projectLeadId, projectLeadName);
          }
        }
      }

      this.logger.log(`Auto-assigned Project Lead "${projectLeadName}" to unassigned nodes on job ${jobId}`);
    } catch (err) {
      this.logger.warn(`Failed to auto-assign Project Lead for job ${jobId}: ${err?.message ?? err}`);
    }
  }
}
