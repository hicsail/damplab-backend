import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../roles/roles.decorator';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { Permission } from './permission.enum';
import { permissionsForRoles } from './role-permissions';
import { Role } from '../roles/roles.enum';
import { NotionBugsResolver } from '../../notion-bugs/notion-bugs.resolver';
import { BugReportResolver } from '../../bug-report/bug-report.resolver';

import { StationResolver } from '../../station/station.resolver';
import { ProtocolMapResolver } from '../../protocol-map/protocol-map.resolver';
import { TemplateResolver } from '../../template/template.resolver';
import { JobResolver } from '../../job/job.resolver';
import { CommentResolver } from '../../comment/comment.resolver';
import { SecureDnaResolver } from '../../securedna/securedna.resolver';
import { ScreeningRunResolver } from '../../job/screening-run.resolver';
import { WorkflowResolver } from '../../workflow/workflow.resolver';
import { WorkflowNodeResolver } from '../../workflow/resolvers/node.resolver';
import { SampleSheetResolver } from '../../workflow/resolvers/sample-sheet.resolver';
import { InventoryResolver } from '../../inventory/inventory.resolver';
import { BookingResolver } from '../../booking/booking.resolver';
import { DampLabServicesResolver } from '../../services/damplab-services.resolver';
import { BundlesResolver } from '../../bundles/bundles.resolver';
import { CategoryResolver } from '../../categories/categories.resolver';
import { ActivityResolver } from '../../activity/activity.resolver';
import { ApiKeyResolver } from '../../api-key/api-key.resolver';
import { AgentController } from '../../agent/agent.controller';
import { ProtocolsController } from '../../protocols/protocols.controller';
import { TrainingResolver } from '../../training/training.resolver';
import { AnnouncementResolver } from '../../announcements/announcement.resolver';
import { CustomerManagementResolver } from '../../workflow/resolvers/customer-management.resolver';
import { CustomerProfileResolver } from '../../customer-profile/customer-profile.resolver';
import { PermissionsResolver } from './permissions.resolver';
import { InvoiceResolver } from '../../invoice/invoice.resolver';
import { JobPaymentResolver } from '../../job-payment/job-payment.resolver';
import { JobChargeResolver } from '../../job-payment/job-charge.resolver';
import { ParameterSetsResolver } from '../../parameter-sets/parameter-sets.resolver';
import { UploadLogResolver } from '../../inventory/upload-log.resolver';
import { CatalogExportResolver } from '../../catalog-export/catalog-export.resolver';

/**
 * The gate on each operation, asserted directly against the decoration metadata.
 *
 * This is the regression guard for the Phase 2b widening: it is what fails if a
 * later edit drops a `@RequirePermission`, or re-narrows one of these back to
 * `@Roles(Role.DamplabStaff)` and silently 403s a technician on page load. The
 * per-role rows below then check the *consequence* — that the roles the matrix
 * says can reach a page actually satisfy its gate.
 */
const reflector = new Reflector();

/** Method first, then class — the same resolution order `AuthRolesGuard` uses. */
const permissionOn = (target: any, method: string): Permission[] | undefined => reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [target.prototype[method], target]);
const rolesOn = (target: any, method: string): Role[] | undefined => reflector.getAllAndOverride<Role[]>(ROLES_KEY, [target.prototype[method], target]);

type Row = [any, string, Permission];

/**
 * Every operation the widening moved, with the permission it moved to. Grouped by
 * the route that reaches it, matching `docs/phase-2b-narrowing-checklist.md`.
 */
const GATES: Row[] = [
  // /stations — the class-level @Roles used to cover the read too, so the page 403'd on load.
  [StationResolver, 'stations', Permission.LabLayoutRead],
  [StationResolver, 'station', Permission.LabLayoutRead],
  [StationResolver, 'createStation', Permission.LabLayoutWrite],
  [StationResolver, 'updateStation', Permission.LabLayoutWrite],
  [StationResolver, 'deleteStation', Permission.LabLayoutWrite],

  // /protocol-map — same class-level problem.
  [ProtocolMapResolver, 'protocolStepMappings', Permission.ProtocolLibraryRead],
  [ProtocolMapResolver, 'resolveProtocol', Permission.ProtocolLibraryRead],
  [ProtocolMapResolver, 'protocolLibrary', Permission.ProtocolLibraryRead],
  [ProtocolMapResolver, 'upsertProtocolStepMapping', Permission.ProtocolLibraryWrite],
  [ProtocolMapResolver, 'deleteProtocolStepMapping', Permission.ProtocolLibraryWrite],

  // The client-facing catalog page. `catalog:view` is baseline, so this denies
  // nobody — it is here so the gate is explicit and a later edit cannot widen it
  // silently. The wide `services` query stays open by omission: the canvas needs
  // it, and its narrowing happens on the fields (see the pricing strip).
  [DampLabServicesResolver, 'catalogServices', Permission.CatalogView],

  // /data_translation — this resolver had NO guard at all before.
  [TemplateResolver, 'templates', Permission.DataTranslationUse],
  [TemplateResolver, 'template', Permission.DataTranslationUse],
  [TemplateResolver, 'templateByName', Permission.DataTranslationUse],
  [TemplateResolver, 'createTemplate', Permission.DataTranslationUse],
  [TemplateResolver, 'updateTemplate', Permission.DataTranslationUse],
  [TemplateResolver, 'deleteTemplate', Permission.DataTranslationUse],
  [TemplateResolver, 'deleteTemplateByName', Permission.DataTranslationUse],

  // /dashboard and /technician_view/:id
  [JobResolver, 'allJobs', Permission.JobsViewAll],
  [JobResolver, 'jobById', Permission.JobsViewAll],
  [JobResolver, 'jobByName', Permission.JobsViewAll],
  [JobResolver, 'jobByWorkflowId', Permission.JobsViewAll],
  [JobResolver, 'jobsFeedStatus', Permission.JobsViewAll],
  [JobResolver, 'markJobsFeedViewed', Permission.JobsViewAll],
  [JobResolver, 'archiveJob', Permission.JobsViewAll],
  [JobResolver, 'unarchiveJob', Permission.JobsViewAll],
  [JobResolver, 'reopenJob', Permission.JobsViewAll],
  [WorkflowResolver, 'workflowById', Permission.JobsViewAll],
  [JobResolver, 'jobClients', Permission.JobsViewAll],
  [JobResolver, 'rerunJobHomologyScreening', Permission.JobsViewAll],
  // Staff's Copy verification link (biosecurity-tweaks): customers have no UI for it.
  [JobResolver, 'startJobCustomerVerification', Permission.JobsViewAll],
  // Refresh of Aclid's state is staff-only too (behaviour 17): every screening operation is
  // refused to a client or equipment user at the gate. The resolver keeps `callerMayAccessJob`
  // as belt and braces.
  [JobResolver, 'refreshJobAclidScreening', Permission.JobsViewAll],
  [SecureDnaResolver, 'screeningBatches', Permission.JobsViewAll],
  [SecureDnaResolver, 'screeningBatch', Permission.JobsViewAll],
  [SecureDnaResolver, 'createSequencesBatch', Permission.JobsViewAll],
  [SecureDnaResolver, 'screenSequencesBatch', Permission.JobsViewAll],
  // Screening history (biosecurity-update). `jobs:view-all` is the whole gate, as on screeningBatch(es).
  [ScreeningRunResolver, 'jobScreeningRuns', Permission.JobsViewAll],
  [ScreeningRunResolver, 'screeningRun', Permission.JobsViewAll],
  // State and message only, never results.
  [ScreeningRunResolver, 'jobAcceptanceScreening', Permission.JobsViewAll],
  // Whether screened values changed since the newest completed screen (biosecurity-evaluate-and-tweak).
  [ScreeningRunResolver, 'jobScreeningFreshness', Permission.JobsViewAll],
  // KYC (biosecurity-evaluate-and-tweak): the customer's effective check, and running a fresh one.
  [ScreeningRunResolver, 'jobKyc', Permission.JobsViewAll],
  [ScreeningRunResolver, 'runJobKyc', Permission.JobsViewAll],
  // The record of what a job was accepted on, and the text a Screen sent (biosecurity-evaluate-and-tweak A3).
  [ScreeningRunResolver, 'jobScreeningAcceptances', Permission.JobsViewAll],
  [ScreeningRunResolver, 'screeningRunSequences', Permission.JobsViewAll],
  // The merged jobs page. Deliberately the BASELINE permission: this one query
  // serves a client and a technician, and the scope is enforced inside the
  // resolver rather than by the gate. See JobResolver.jobsForViewer.
  [JobResolver, 'jobsForViewer', Permission.JobsView],
  // Collaborators. Baseline, scoped inside: membership (or damplab-staff /
  // jobs:view-all) is checked in the resolver with `callerMayAccessJob`.
  [JobResolver, 'addJobMember', Permission.JobsView],
  [JobResolver, 'removeJobMember', Permission.JobsView],
  [JobResolver, 'setJobDescription', Permission.JobsView],

  // Comments (F1). Baseline, scoped inside to the job's members and jobs:view-all.
  [CommentResolver, 'commentsByJobId', Permission.JobsView],
  [CommentResolver, 'commentById', Permission.JobsView],
  [CommentResolver, 'commentsByNodeId', Permission.JobsView],
  [CommentResolver, 'createComment', Permission.JobsView],
  [CommentResolver, 'updateComment', Permission.JobsView],
  [CommentResolver, 'deleteComment', Permission.JobsView],

  // /lab-monitor/:screen
  [WorkflowNodeResolver, 'getLabMonitorNodes', Permission.LabMonitorView],
  [WorkflowNodeResolver, 'getLabMonitorStaffList', Permission.LabMonitorView],
  [WorkflowNodeResolver, 'changeWorkflowNodeState', Permission.LabMonitorView],
  [WorkflowNodeResolver, 'updateWorkflowNodeAssignee', Permission.LabMonitorView],
  [WorkflowNodeResolver, 'updateWorkflowNodeEstimatedTime', Permission.LabMonitorView],
  [WorkflowNodeResolver, 'setWorkflowNodeUsedInventory', Permission.LabMonitorView],
  [WorkflowResolver, 'getWorkflowByState', Permission.LabMonitorView],
  [WorkflowResolver, 'getWorkflowsByStateForLabMonitor', Permission.LabMonitorView],
  [WorkflowResolver, 'changeWorkflowState', Permission.LabMonitorView],

  // Lab monitor archiving — a state-transition permission, not a page one.
  // Everyone with labmonitor:view may move a card to COMPLETE; only an
  // administrator may take it off the board.
  [WorkflowNodeResolver, 'archiveWorkflowNode', Permission.LabMonitorArchive],
  [WorkflowNodeResolver, 'unarchiveWorkflowNode', Permission.LabMonitorArchive],

  // /technician_bench
  [WorkflowNodeResolver, 'assignedOperations', Permission.BenchUse],
  [WorkflowNodeResolver, 'setWorkflowNodeCompletedSteps', Permission.BenchUse],
  [WorkflowNodeResolver, 'setWorkflowNodeEquipmentReserved', Permission.BenchUse],

  // /inventory and /inventory-calendar
  [WorkflowNodeResolver, 'getInProgressNodesHoldingInventory', Permission.InventoryRead],
  [WorkflowNodeResolver, 'inventoryAvailability', Permission.InventoryRead],
  [InventoryResolver, 'inventoryItems', Permission.InventoryRead],
  [BookingResolver, 'bookings', Permission.InventoryRead],
  [InventoryResolver, 'createInventoryItem', Permission.InventoryWrite],
  [InventoryResolver, 'updateInventoryItem', Permission.InventoryWrite],
  [InventoryResolver, 'deleteInventoryItem', Permission.InventoryWrite],
  // Came in from main gated `@Roles(Role.DamplabStaff)` and was carried over to the
  // permission vocabulary during the merge. Pinned here rather than exercised live:
  // it hard-deletes every inventory item, so a test that proved the gate by calling
  // it would have to succeed once to be meaningful.
  [InventoryResolver, 'deleteAllInventoryItems', Permission.InventoryWrite],

  // Billing acts that live on pages lower tiers can now reach.
  [BookingResolver, 'confirmBookingUsage', Permission.BillingView],
  [BookingResolver, 'billableBookings', Permission.BillingView],

  // Voiding an invoice reverses a financial record, so it sits above
  // `billing:view` and above generating one. `createInvoice` is deliberately
  // absent from this table: it still hand-rolls a `damplab-staff` check inside
  // InvoiceService, and migrating it is separate work.
  [InvoiceResolver, 'voidInvoice', Permission.BillingWrite],
  // A preview reads the whole job's billing and exists only to prepare an
  // issue, so it is gated like one.
  [InvoiceResolver, 'invoicePreview', Permission.BillingWrite],

  // Recording money in or out is a financial write, the same tier as voiding an
  // invoice.
  [JobPaymentResolver, 'recordJobPayment', Permission.BillingWrite],
  [JobPaymentResolver, 'voidJobPayment', Permission.BillingWrite],

  // Adding or voiding a charge moves the job's balance, the same tier as
  // recording a payment.
  [JobChargeResolver, 'addJobCharge', Permission.BillingWrite],
  [JobChargeResolver, 'voidJobCharge', Permission.BillingWrite],

  // Job-scoped equipment booking. `inventory:book` is the tier; being on the job
  // is checked inside JobEquipmentBookingService.
  [BookingResolver, 'createJobEquipmentBooking', Permission.InventoryBook],
  [BookingResolver, 'updateJobEquipmentBooking', Permission.InventoryBook],
  [BookingResolver, 'setJobBookingBlock', Permission.BillingView],
  [BookingResolver, 'approveBooking', Permission.InventoryWrite],
  [BookingResolver, 'declineBooking', Permission.InventoryWrite],

  // /edit
  [DampLabServicesResolver, 'createService', Permission.CatalogEditorWrite],
  [DampLabServicesResolver, 'updateService', Permission.CatalogEditorWrite],
  [DampLabServicesResolver, 'deleteService', Permission.CatalogEditorWrite],
  [BundlesResolver, 'createBundle', Permission.CatalogEditorWrite],
  [BundlesResolver, 'updateBundle', Permission.CatalogEditorWrite],
  [BundlesResolver, 'deleteBundle', Permission.CatalogEditorWrite],
  [CategoryResolver, 'createCategory', Permission.CatalogEditorWrite],
  [CategoryResolver, 'updateCategory', Permission.CatalogEditorWrite],
  [CategoryResolver, 'deleteCategory', Permission.CatalogEditorWrite],
  [DampLabServicesResolver, 'deletedServiceIds', Permission.CatalogEditorRead],
  [ParameterSetsResolver, 'parameterSets', Permission.CatalogEditorRead],
  [ParameterSetsResolver, 'parameterSet', Permission.CatalogEditorRead],
  [ParameterSetsResolver, 'createParameterSet', Permission.CatalogEditorWrite],
  [ParameterSetsResolver, 'updateParameterSet', Permission.CatalogEditorWrite],
  [ParameterSetsResolver, 'deleteParameterSet', Permission.CatalogEditorWrite],
  [CatalogExportResolver, 'catalogExport', Permission.CatalogEditorWrite],

  // Upload history. Was @Roles(DamplabStaff), which 403'd the technicians the
  // route admits (F4).
  [UploadLogResolver, 'uploadLogs', Permission.CatalogEditorRead],
  [UploadLogResolver, 'uploadLog', Permission.CatalogEditorRead],

  // Samples spreadsheets. The blank template is catalog data — staff attach it,
  // and anyone who can see the catalog may download it, because the canvas is
  // where a customer picks it up. Replacing a filled-in sheet is open at the
  // baseline and scoped *inside* the resolver to the job's own actors (owner,
  // named client, jobs:view-all) with `callerMayAccessJob`.
  [SampleSheetResolver, 'sampleSheetTemplateUploadUrl', Permission.CatalogEditorWrite],
  [SampleSheetResolver, 'sampleSheetTemplateUrl', Permission.CatalogView],
  [SampleSheetResolver, 'parameterSetSampleSheetTemplateUrl', Permission.CatalogEditorRead],
  [SampleSheetResolver, 'replaceSampleSheet', Permission.JobsView],

  // Learning Hub. `training:read` is baseline; whether *drafts* come back is
  // decided from the caller's training:write inside the resolver, not from an
  // argument, so an unpublished guide cannot be read by asking for it.
  // The Learning Hub is a PDF library now, not a markdown editor. Read is baseline —
  // everyone reaches the page — and the *audience* on each document narrows the rows,
  // which is why the download entry point is training:read rather than something
  // narrower: it checks the audience itself.
  [TrainingResolver, 'trainingResources', Permission.TrainingRead],
  [TrainingResolver, 'trainingResourceDownloadUrl', Permission.TrainingRead],
  [TrainingResolver, 'createTrainingResource', Permission.TrainingWrite],
  [TrainingResolver, 'updateTrainingResource', Permission.TrainingWrite],
  [TrainingResolver, 'createTrainingFileUploadUrl', Permission.TrainingWrite],
  [TrainingResolver, 'attachTrainingFile', Permission.TrainingWrite],
  [TrainingResolver, 'deleteTrainingResource', Permission.TrainingWrite],

  // Announcements. `announcements:read` is baseline and stays open to everyone —
  // what narrows is the rows, by audience, inside the resolver.
  [AnnouncementResolver, 'announcements', Permission.AnnouncementsRead],
  [AnnouncementResolver, 'allAnnouncements', Permission.AnnouncementsWrite],
  [AnnouncementResolver, 'createAnnouncement', Permission.AnnouncementsWrite],
  [AnnouncementResolver, 'updateAnnouncement', Permission.AnnouncementsWrite],
  [AnnouncementResolver, 'deleteAnnouncement', Permission.AnnouncementsWrite],

  // Administrator-only surfaces, re-pointed off the role so there is one vocabulary.
  [ActivityResolver, 'activityEvents', Permission.LabStatusTvView],
  [ActivityResolver, 'jobActivityTimeline', Permission.JobsView],
  [ApiKeyResolver, 'createApiKey', Permission.ApiKeysManage],
  [AgentController, 'labStatusChat', Permission.LabAssistantUse],

  // /customer-management — both axes, and the view-as dropdown that reads the same
  // tier vocabulary. All administrator-only: these write realm group membership in a
  // realm shared by staging and production.
  [CustomerManagementResolver, 'listKeycloakUsersForCustomerManagement', Permission.CustomersManage],
  [CustomerManagementResolver, 'searchKeycloakUsersForCustomerManagement', Permission.CustomersManage],
  [CustomerManagementResolver, 'setUserKeycloakCustomerCategory', Permission.CustomersManage],
  [CustomerManagementResolver, 'setUserKeycloakAccessTier', Permission.CustomersManage],
  [CustomerProfileResolver, 'updateCustomerProfile', Permission.CustomersManage],
  [PermissionsResolver, 'rolePreviews', Permission.CustomersManage],
  // Bug tracker (Notion). The reads are baseline and scoped inside NotionBugsService
  // (own rows in own env, or everything with bugbacklog:view) — the jobsForViewer shape.
  [NotionBugsResolver, 'bugItems', Permission.BugsReport],
  [NotionBugsResolver, 'bugItem', Permission.BugsReport],
  [NotionBugsResolver, 'bugFormOptions', Permission.BugsReport],
  [NotionBugsResolver, 'bugTrackerStatus', Permission.BugBacklogView],
  [NotionBugsResolver, 'bugReportsPendingNotion', Permission.BugBacklogView],
  [NotionBugsResolver, 'reportBug', Permission.BugsReport],
  // Reporter-only inside NotionBugWriterService (D7).
  [NotionBugsResolver, 'createBugAttachmentUploadUrls', Permission.BugsReport],
  [NotionBugsResolver, 'addBugAttachments', Permission.BugsReport],
  // Comments: may see the row (R4) and the row is in this env (R6), checked inside.
  [NotionBugsResolver, 'createBugCommentUploadUrls', Permission.BugsReport],
  [NotionBugsResolver, 'addBugComment', Permission.BugsReport],
  [NotionBugsResolver, 'retryBugToNotion', Permission.BugBacklogView],
  // The raw Mongo reports carry every reporter's email; staff only now.
  [BugReportResolver, 'bugReports', Permission.BugBacklogView],
  [BugReportResolver, 'bugReportById', Permission.BugBacklogView]
];

describe('Phase 2b widening — the gate on each operation', () => {
  it.each(GATES)('%p.%s requires %s', (target, method, permission) => {
    expect({ method, permissions: permissionOn(target, method) }).toEqual({ method, permissions: [permission] });
  });

  /**
   * The one gate that cannot be a decoration. `/api/protocols/:id` is reached from
   * BOTH the technician bench (`bench:use`) and the Protocol Library
   * (`protocol-library:read`), and `@RequirePermission` requires *all* the
   * permissions it lists — so an either/or has to be an inline check. Asserted here
   * so a later "tidy this up into a decorator" is caught. (Equipment users held
   * bench:use without protocol-library:read until 2026-09-18, which is what made
   * the either/or visible; the shape is kept so the two pages stay independent.)
   */
  it('leaves the protocols proxy on an inline either/or check, not a decoration', () => {
    expect(permissionOn(ProtocolsController, 'getProtocol')).toBeUndefined();
    expect(rolesOn(ProtocolsController, 'getProtocol')).toBeUndefined();
    const equipmentUser = permissionsForRoles([Role.ClientUnassistedEquipmentUser]);
    expect(equipmentUser.has(Permission.BenchUse)).toBe(false);
    expect(equipmentUser.has(Permission.ProtocolLibraryRead)).toBe(false);
  });

  /**
   * Also deliberately undecorated. `jobEquipmentBooking` is the client's own job
   * page: a customer with no inventory permission must still load it and read
   * "Booking opens once the Statement of Work is signed by both parties." The
   * scope is enforced inside the resolver, which answers HIDDEN and nothing else
   * to anyone who is not on the job or staff. Gating it on
   * inventory:book would 403 every ordinary client on page load.
   */
  it('leaves the job equipment-booking query ungated, with the scope enforced inside', () => {
    expect(permissionOn(BookingResolver, 'jobEquipmentBooking')).toBeUndefined();
    expect(rolesOn(BookingResolver, 'jobEquipmentBooking')).toBeUndefined();
  });

  /**
   * Ungated for the same reason `jobEquipmentBooking` is: these load on a
   * customer's own job page, and a client holds neither billing permission.
   * The scope is `assertMayReadJobFinancials` inside the resolver, which refuses
   * anyone who is not staff, the creator, or the named client.
   */
  it('leaves the job billing reads ungated, with the scope enforced inside', () => {
    for (const method of ['jobBalance', 'jobPayments']) {
      expect(permissionOn(JobPaymentResolver, method)).toBeUndefined();
      expect(rolesOn(JobPaymentResolver, method)).toBeUndefined();
    }
    expect(permissionOn(JobChargeResolver, 'jobCharges')).toBeUndefined();
    expect(rolesOn(JobChargeResolver, 'jobCharges')).toBeUndefined();
    expect(permissionOn(InvoiceResolver, 'invoicesByJobId')).toBeUndefined();
    expect(rolesOn(InvoiceResolver, 'invoicesByJobId')).toBeUndefined();
  });

  /**
   * The write depends on *what* was uploaded — inventory:write for an inventory
   * log, catalog-editor:write for an OPERATION, PARAMETER_SET, BUNDLE or
   * SOW_SECTION log — so it is an inline check (pinned per type in
   * inventory/upload-log.permissions.spec.ts).
   */
  it('leaves createUploadLog on an inline per-type check, not a decoration', () => {
    expect(permissionOn(UploadLogResolver, 'createUploadLog')).toBeUndefined();
    expect(rolesOn(UploadLogResolver, 'createUploadLog')).toBeUndefined();
  });

  it('leaves no @Roles behind on any of them', () => {
    // A leftover @Roles(DamplabStaff) is evaluated IN ADDITION to the permission,
    // so it would silently re-deny every technician the widening was for.
    const leftovers = GATES.filter(([target, method]) => (rolesOn(target, method) ?? []).length > 0).map(([target, method]) => `${target.name}.${method}`);
    expect(leftovers).toEqual([]);
  });
});

describe('Phase 2b widening — who each gate lets through', () => {
  const roleSets: Array<[string, Set<Permission>]> = [
    ['administrator', permissionsForRoles([Role.DamplabStaff])],
    ['technician', permissionsForRoles([Role.Technician])],
    ['equipment user', permissionsForRoles([Role.ClientUnassistedEquipmentUser])],
    ['client', permissionsForRoles([])]
  ];

  const reach = (permission: Permission): string[] => roleSets.filter(([, granted]) => granted.has(permission)).map(([name]) => name);

  /**
   * The point of the whole phase: these are the pages Phase 2a moved down a tier
   * without moving the resolvers behind them, so their occupants got a homepage
   * full of buttons that 403'd on load.
   */
  it('lets a technician load every page the routes now give them', () => {
    for (const permission of [
      Permission.LabLayoutRead,
      Permission.ProtocolLibraryRead,
      Permission.JobsViewAll,
      Permission.LabMonitorView,
      Permission.InventoryRead,
      Permission.InventorySchedule,
      Permission.BenchUse,
      Permission.CatalogEditorRead,
      Permission.LabAssistantUse
    ]) {
      expect({ permission, reachable: reach(permission).includes('technician') }).toEqual({ permission, reachable: true });
    }
  });

  it('lets an equipment user reach the Inventory Schedule but not My Bench or the Lab Monitors', () => {
    expect(reach(Permission.InventorySchedule)).toContain('equipment user');
    expect(reach(Permission.InventoryRead)).toContain('equipment user');
    expect(reach(Permission.BenchUse)).toEqual(['administrator', 'technician']);
    expect(reach(Permission.LabMonitorView)).toEqual(['administrator', 'technician']);
    expect(reach(Permission.JobSubmitForClient)).toEqual(['administrator']);
  });

  it('does not let a technician or equipment user write the catalog, layout or inventory', () => {
    for (const permission of [Permission.CatalogEditorWrite, Permission.LabLayoutWrite, Permission.InventoryWrite]) {
      expect({ permission, reach: reach(permission) }).toEqual({ permission, reach: ['administrator'] });
    }
  });

  /**
   * Voiding is the one billing act above the page: a technician who can see the
   * Billing page must not be able to reverse a charge from it.
   */
  it('keeps voiding an invoice above viewing billing', () => {
    expect(reach(Permission.BillingWrite)).toEqual(['administrator']);
    expect(reach(Permission.BillingView)).toEqual(['administrator']);
  });

  it('keeps confirm-usage administrator-only even though the page it sits on widened', () => {
    expect(reach(Permission.BillingView)).toEqual(['administrator']);
  });

  it('keeps the client baseline out of every widened page', () => {
    // `catalog:view` is the one baseline permission in the table — it gates the
    // client-facing catalog, which clients are supposed to reach. Everything else
    // here is above the floor.
    for (const [, , permission] of GATES) {
      // The five baseline permissions in the table. Each gates a page everyone
      // reaches, and each narrows *what comes back* inside its resolver rather than
      // at the gate: the catalog's pricing tiers, the jobs scope, announcement
      // audiences, unpublished guides, and the bug tracker's own-rows scope. Everything else here is above the floor.
      if ([Permission.CatalogView, Permission.JobsView, Permission.TrainingRead, Permission.AnnouncementsRead, Permission.BugsReport].includes(permission)) continue;
      expect({ permission, client: reach(permission).includes('client') }).toEqual({ permission, client: false });
    }
    expect(reach(Permission.CatalogView)).toContain('client');
    expect(reach(Permission.JobsView)).toContain('client');
    expect(reach(Permission.TrainingRead)).toContain('client');
    expect(reach(Permission.AnnouncementsRead)).toContain('client');
    expect(reach(Permission.BugsReport)).toContain('client');
  });
});
