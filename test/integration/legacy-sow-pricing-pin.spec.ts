import mongoose from 'mongoose';
import { SOWService } from '../../src/sow/sow.service';
import { gql, resetDb, seedService, startTestApp, stopTestApp, TestApp } from './harness';
import * as F from './sow-flow';

/**
 * A regression pin for SOWs written before line prices could be edited
 * (sow-line-price-override, amendment A2). Such a SOW must not change at all.
 *
 * This is a characterization spec. It was written against the code as it stood
 * before that run, so every figure below is what that code produces. Every
 * later change must leave it green.
 *
 * "Written before" is a shape, and the shape is made, not hand-built. A real
 * SOW is created through the front door and then stripped, through the
 * driver, of everything the run adds: `nodeId` (and the catalog figures) on
 * every service line, and the `lineOverrides` key itself, absent rather than
 * `[]`, on `SOW.pricing` and on every version's `inputs`. On code from before
 * the run the strip finds nothing to remove. The pattern comes from
 * legacy-unversioned-sow.spec.ts.
 *
 * The stored lines are also renamed, each one differently. A line whose name
 * moved to another step, or fell back to the node's label, would otherwise
 * pass unnoticed.
 *
 * New fields are read only through the driver, never GraphQL: on the code this
 * pin was written against, selecting them fails validation.
 */

jest.setTimeout(120000);

/** Parameter-priced, so its lines carry a breakdown the Fee Schedule and the invoice print. */
const SEQUENCING = {
  name: 'Sequencing',
  pricingMode: 'PARAMETER',
  price: undefined,
  internalPrice: undefined,
  externalAcademicPrice: undefined,
  externalMarketPrice: undefined,
  externalNoSalaryPrice: undefined,
  parameters: [
    { id: 'kit', name: 'Kit', type: 'dropdown', options: [{ id: 'standard', name: 'Standard', price: 50 }] },
    { id: 'samples', name: 'Samples', type: 'number', isPriceMultiplier: true }
  ]
};

const sequencingNode = (id: string, serviceId: string, samples: number): Record<string, unknown> => ({
  id,
  label: 'Sequencing',
  serviceId,
  additionalInstructions: '',
  formData: [
    { id: 'kit', value: 'standard' },
    { id: 'samples', value: samples }
  ]
});

/** Written onto the stored lines by position, so they differ from the node labels and from each other. */
const LEGACY_NAMES = [
  { name: 'PCR backbone', description: 'Amplify the plasmid backbone', category: 'cloning' },
  { name: 'Sequencing first pass', description: 'Two samples', category: 'sequencing' },
  { name: 'Sequencing confirmation', description: 'Five samples', category: 'sequencing-qc' }
];

const KIT = [{ label: 'Kit: Standard', quantity: 1, unitPrice: 50, total: 50 }];

/**
 * Hand-computed, to the cent. PCR is `seedService`'s default, $100 to internal
 * customers at multiplier 1. Sequencing prices its Standard kit at $50 a sample,
 * so 2 samples are $50 x 2 = $100 and 5 samples are $50 x 5 = $250.
 */
function expectedLines(ids: { pcr: string; seq: string }): unknown[] {
  return [
    { serviceId: ids.pcr, ...LEGACY_NAMES[0], cost: 100, unitCost: 100, multiplier: 1, pricingDetails: null },
    { serviceId: ids.seq, ...LEGACY_NAMES[1], cost: 100, unitCost: 50, multiplier: 2, pricingDetails: KIT },
    { serviceId: ids.seq, ...LEGACY_NAMES[2], cost: 250, unitCost: 50, multiplier: 5, pricingDetails: KIT }
  ];
}

/** $100 + $100 + $250 = $450, less a $45 discount = $405. No equipment lines. */
const TOTALS = { baseCost: 450, totalCost: 405, estimatedEquipmentCost: 0 };
const PILOT_DISCOUNT = { type: 'DISCOUNT', description: 'Pilot discount', amount: 45, unitAmount: null, multiplier: null, category: null, reason: null };
const ADJUSTMENTS = [{ type: 'DISCOUNT', description: 'Pilot discount', amount: 45 }];

const FEE_SCHEDULE = [
  'This engagement will be conducted on a Project basis. The total value for the Operations pursuant to this SOW is presented below.',
  '',
  'Pricing category: Internal customers',
  '',
  '- PCR backbone — $100.00',
  '- Sequencing first pass — $50.00 x 2 = $100.00',
  '    - Kit: Standard — 1 x $50.00 = $50.00',
  '- Sequencing confirmation — $50.00 x 5 = $250.00',
  '    - Kit: Standard — 1 x $50.00 = $50.00',
  '- Pilot discount: -$45.00',
  '',
  'Total: $405.00',
  '',
  'Upon completion of the initial performance period, University and the Client will have the option to renew this SOW for an additional then-stated project for those resources identified.'
].join('\n');

/** Everything on a line that a customer reads or is billed, and none of the ids the run adds. */
function figures(line: any): unknown {
  const details = (line?.pricingDetails ?? []).map((d: any) => ({ label: d.label, quantity: Number(d.quantity), unitPrice: Number(d.unitPrice), total: Number(d.total) }));
  return {
    serviceId: String(line.serviceId),
    name: line.name,
    description: line.description,
    category: line.category,
    cost: Number(line.cost),
    unitCost: line.unitCost ?? null,
    multiplier: line.multiplier ?? null,
    pricingDetails: details.length ? details : null
  };
}

const VERSION = `
  versionNumber
  status
  fields { key value }
  inputs {
    baseCost
    totalCost
    estimatedEquipmentCost
    services { serviceId name description cost unitCost multiplier category pricingDetails { label quantity unitPrice total } }
    adjustments { type description amount }
  }
`;

describe('a SOW written before line prices could be edited (A2 regression pin)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await startTestApp();
  });
  afterAll(async () => {
    await stopTestApp(ctx);
  });
  beforeEach(async () => {
    await resetDb(ctx);
  });

  const db = (): NonNullable<TestApp['connection']['db']> => {
    const handle = ctx.connection.db;
    if (!handle) throw new Error('Mongo connection is not established');
    return handle;
  };

  const rawSow = async (sowId: string): Promise<any> =>
    db()
      .collection('sows')
      .findOne({ _id: new mongoose.Types.ObjectId(sowId) });
  const rawVersions = async (sowId: string): Promise<any[]> => db().collection('sow_versions').find({ sowId }).toArray();

  /**
   * Removes everything the run adds, from the SOW and from every version.
   * `rename` also writes LEGACY_NAMES onto the lines; it is used once, before
   * the first save, so the document text is generated from those names.
   */
  async function toPreChangeShape(sowId: string, opts: { rename?: boolean } = {}): Promise<void> {
    const strip = (lines: any[] = []): any[] =>
      lines.map((line, i) => {
        const rest = { ...line };
        for (const key of ['nodeId', 'catalogUnitCost', 'catalogCost']) delete rest[key];
        return opts.rename ? { ...rest, ...LEGACY_NAMES[i] } : rest;
      });
    const sow = await rawSow(sowId);
    await db()
      .collection('sows')
      .updateOne({ _id: sow._id }, { $set: { services: strip(sow.services) }, $unset: { 'pricing.lineOverrides': '' } });
    for (const version of await rawVersions(sowId)) {
      await db()
        .collection('sow_versions')
        .updateOne({ _id: version._id }, { $set: { 'inputs.services': strip(version.inputs?.services) }, $unset: { 'inputs.lineOverrides': '' } });
    }
  }

  interface Legacy {
    jobId: string;
    sowId: string;
    ids: { pcr: string; seq: string };
  }

  /**
   * An open draft written before the change: PCR once and Sequencing twice,
   * internal pricing, a $45 discount, every section filled in.
   */
  async function legacyDraft(): Promise<Legacy> {
    const pcr = await seedService(ctx);
    const seq = await seedService(ctx, SEQUENCING);
    const workflow = {
      name: 'Workflow A',
      nodes: [{ id: 'node-pcr', label: 'PCR', serviceId: pcr, additionalInstructions: '', formData: [] }, sequencingNode('node-seq-1', seq, 2), sequencingNode('node-seq-2', seq, 5)],
      edges: []
    };
    const job = await F.createJob(ctx, 'customer', [workflow]);
    // Before acceptance: the category is part of the accepted fingerprint.
    await F.changeJobCustomerCategory(ctx, 'staff', job.id, 'INTERNAL_CUSTOMERS');
    await F.reviewJob(ctx, 'staff', job.id, 'ACCEPT', `op-accept-${job.id}`);
    const sow = await F.createSowForJob(ctx, 'staff', job.id);
    await toPreChangeShape(sow.id, { rename: true });

    const fresh = await F.readSow(ctx, 'staff', sow.id);
    await F.saveSowVersion(ctx, 'staff', sow.id, fresh.currentVersion, { note: 'Filled in', inputs: { adjustments: [PILOT_DISCOUNT] } });
    await toPreChangeShape(sow.id);
    return { jobId: job.id, sowId: sow.id, ids: { pcr, seq } };
  }

  /** The same SOW, sent, signed and countersigned before the change. */
  async function legacyFinal(): Promise<Legacy> {
    const legacy = await legacyDraft();
    await F.sendSowToCustomer(ctx, 'staff', legacy.sowId);
    const sent = await F.readSow(ctx, 'staff', legacy.sowId);
    await F.signSow(ctx, 'customer', legacy.sowId, F.signatureFor(sent.activeVersion, 'Cara Client'));
    await F.finalizeSow(ctx, 'staff', legacy.sowId, 'Tess Technician');
    await toPreChangeShape(legacy.sowId);
    return legacy;
  }

  async function sowState(sowId: string): Promise<any> {
    const data = await gql(
      ctx,
      'staff',
      `query ($id: ID!) {
        sowById(id: $id) {
          documentStale
          currentVersionNumber
          activeVersionNumber
          currentVersion { ${VERSION} }
          activeVersion { ${VERSION} }
          actionGate { sendBlockers countersignBlockers }
        }
      }`,
      { id: sowId }
    );
    return data.sowById;
  }

  async function discardDraft(sowId: string, versionNumber: number): Promise<void> {
    await gql(ctx, 'staff', `mutation ($sowId: ID!, $n: Int!) { discardSowDraft(sowId: $sowId, versionNumber: $n) { id } }`, { sowId, n: versionNumber });
  }

  async function createInvoice(jobId: string): Promise<any> {
    const data = await gql(
      ctx,
      'staff',
      `mutation ($input: CreateInvoiceInput!) {
        createInvoice(input: $input) {
          subtotal
          totalCost
          services { serviceId name description cost unitCost multiplier category pricingDetails { label quantity unitPrice total } }
        }
      }`,
      { input: { jobId } }
    );
    return data.createInvoice;
  }

  async function jobBalance(jobId: string): Promise<any> {
    const data = await gql(ctx, 'staff', `query ($jobId: ID!) { jobBalance(jobId: $jobId) { serviceCharges adjustmentCharges chargesToDate balanceDue } }`, { jobId });
    return data.jobBalance;
  }

  const sync = async (jobId: string): Promise<void> => ctx.app.get(SOWService, { strict: false }).syncServicesFromJobWorkflows(jobId);

  /** The stored billing core: lines, totals, adjustments, no line price, not out of date. */
  async function expectCoreUnchanged(legacy: Legacy): Promise<void> {
    const sow = await rawSow(legacy.sowId);
    expect(sow.services.map(figures)).toEqual(expectedLines(legacy.ids));
    expect(sow.services.some((l: any) => 'catalogUnitCost' in l || 'catalogCost' in l)).toBe(false);
    expect({ baseCost: sow.pricing.baseCost, totalCost: sow.pricing.totalCost, estimatedEquipmentCost: sow.pricing.estimatedEquipmentCost ?? 0 }).toEqual(TOTALS);
    expect(sow.pricing.adjustments.map((a: any) => ({ type: a.type, description: a.description, amount: a.amount }))).toEqual(ADJUSTMENTS);
    expect(sow.pricing.lineOverrides ?? []).toEqual([]);
    expect(sow.documentStale).toBe(false);
    for (const version of await rawVersions(legacy.sowId)) {
      expect((version.inputs?.services ?? []).some((l: any) => 'catalogUnitCost' in l || 'catalogCost' in l)).toBe(false);
      expect(version.inputs?.lineOverrides ?? []).toEqual([]);
    }
  }

  /** A version as GraphQL returns it: lines, totals, adjustments and the Fee Schedule text. */
  function expectVersionUnchanged(version: any, legacy: Legacy): void {
    expect(version.inputs.services.map(figures)).toEqual(expectedLines(legacy.ids));
    expect({ baseCost: version.inputs.baseCost, totalCost: version.inputs.totalCost, estimatedEquipmentCost: version.inputs.estimatedEquipmentCost ?? 0 }).toEqual(TOTALS);
    expect(version.inputs.adjustments).toEqual(ADJUSTMENTS);
    expect(version.fields.find((f: any) => f.key === 'feeSchedule')?.value).toBe(FEE_SCHEDULE);
  }

  function expectNotOutOfDate(state: any): void {
    expect(state.documentStale).toBe(false);
    for (const blockers of [state.actionGate.sendBlockers, state.actionGate.countersignBlockers]) {
      expect(blockers).not.toContain('DOCUMENT_STALE');
      expect(blockers).not.toContain('JOB_CHANGED_SINCE_ACCEPTANCE');
    }
  }

  /** What an invoice on the countersigned version bills, line by line and in total. */
  async function expectInvoiceUnchanged(legacy: Legacy): Promise<void> {
    const invoice = await createInvoice(legacy.jobId);
    expect(invoice.services.map(figures)).toEqual(expectedLines(legacy.ids));
    expect({ subtotal: invoice.subtotal, totalCost: invoice.totalCost }).toEqual({ subtotal: 405, totalCost: 405 });
    expect(await jobBalance(legacy.jobId)).toEqual({ serviceCharges: 450, adjustmentCharges: -45, chargesToDate: 405, balanceDue: 405 });
  }

  /**
   * The paths an open draft can take. Registered once per shape of draft, so
   * every shape is held to the same figures.
   */
  function openDraftPaths(make: () => Promise<Legacy>): void {
    it('keeps every figure through a save without Recalculate', async () => {
      const legacy = await make();
      const fresh = await F.readSow(ctx, 'staff', legacy.sowId);

      const saved = await F.saveSowVersion(ctx, 'staff', legacy.sowId, fresh.currentVersion, { note: 'Fixed a typo in the scope' });

      expect(saved.versionNumber).toBeGreaterThan(fresh.currentVersion.versionNumber);
      await expectCoreUnchanged(legacy);
      const state = await sowState(legacy.sowId);
      expectVersionUnchanged(state.currentVersion, legacy);
      expectNotOutOfDate(state);
    });

    it('keeps every figure, name and category through a job→SOW sync', async () => {
      const legacy = await make();

      await sync(legacy.jobId);

      await expectCoreUnchanged(legacy);
      const state = await sowState(legacy.sowId);
      expectVersionUnchanged(state.currentVersion, legacy);
      expectNotOutOfDate(state);
    });

    it('keeps every figure when a draft is discarded', async () => {
      const legacy = await make();
      const before = await F.readSow(ctx, 'staff', legacy.sowId);
      // Billing-neutral on purpose: a draft that changed an adjustment would pin
      // the pre-existing F2 bug (the core keeps the discarded draft's billing).
      const draft = await F.saveSowVersion(ctx, 'staff', legacy.sowId, before.currentVersion, { note: 'Scratch draft' });

      await discardDraft(legacy.sowId, draft.versionNumber);

      await expectCoreUnchanged(legacy);
      const state = await sowState(legacy.sowId);
      expect(state.currentVersionNumber).toBe(before.currentVersionNumber);
      expectVersionUnchanged(state.currentVersion, legacy);
      expectNotOutOfDate(state);
    });

    it('carries every figure through send, sign and countersign, and the invoice bills them', async () => {
      const legacy = await make();

      const sent = await F.sendSowToCustomer(ctx, 'staff', legacy.sowId);
      const forSigning = await F.readSow(ctx, 'staff', legacy.sowId);
      const signed = await F.signSow(ctx, 'customer', legacy.sowId, F.signatureFor(forSigning.activeVersion, 'Cara Client'));
      await F.finalizeSow(ctx, 'staff', legacy.sowId, 'Tess Technician');

      const state = await sowState(legacy.sowId);
      expect(state.activeVersion.status).toBe('FINAL');
      for (const versionNumber of [sent.versionNumber, signed.versionNumber]) {
        const version = await gql(ctx, 'staff', `query ($id: ID!, $n: Int!) { sowVersion(sowId: $id, versionNumber: $n) { ${VERSION} } }`, { id: legacy.sowId, n: versionNumber });
        expectVersionUnchanged(version.sowVersion, legacy);
      }
      expectVersionUnchanged(state.activeVersion, legacy);
      await expectCoreUnchanged(legacy);
      await expectInvoiceUnchanged(legacy);
    });
  }

  describe('an open draft', () => {
    it('starts in the pre-change shape: no step ids, no line-price list at all', async () => {
      const legacy = await legacyDraft();
      const sow = await rawSow(legacy.sowId);
      expect(sow.services.some((l: any) => 'nodeId' in l)).toBe(false);
      expect('lineOverrides' in sow.pricing).toBe(false);
      for (const version of await rawVersions(legacy.sowId)) {
        expect(version.inputs.services.some((l: any) => 'nodeId' in l)).toBe(false);
        expect('lineOverrides' in version.inputs).toBe(false);
      }
      await expectCoreUnchanged(legacy);
      const state = await sowState(legacy.sowId);
      expectVersionUnchanged(state.currentVersion, legacy);
      expectNotOutOfDate(state);
    });

    openDraftPaths(legacyDraft);
  });

  describe('a SOW countersigned before the change', () => {
    it('keeps every figure through a sync, and the invoice bills them', async () => {
      const legacy = await legacyFinal();

      await sync(legacy.jobId);

      await expectCoreUnchanged(legacy);
      const state = await sowState(legacy.sowId);
      expect(state.activeVersion.status).toBe('FINAL');
      expectVersionUnchanged(state.activeVersion, legacy);
      await expectInvoiceUnchanged(legacy);
    });
  });

  /**
   * The same draft after one save from the new editor, which sends an empty
   * line-price list. The save links PCR, the only service on one line of each
   * side, and leaves both Sequencing lines without an id (A1).
   */
  async function linkedLegacyDraft(): Promise<Legacy> {
    const legacy = await legacyDraft();
    const fresh = await F.readSow(ctx, 'staff', legacy.sowId);
    await F.saveSowVersion(ctx, 'staff', legacy.sowId, fresh.currentVersion, { note: 'Opened in the new editor', inputs: { lineOverrides: [] } });
    return legacy;
  }

  /** The PCR step's id as the server links it: the job's own (serviceId, nodeId) pairs. */
  async function pcrNodeId(legacy: Legacy): Promise<string> {
    const steps = await ctx.app.get(SOWService, { strict: false }).jobStepIds({ jobId: legacy.jobId } as any);
    const step = steps.find((s) => s.serviceId === legacy.ids.pcr);
    if (!step) throw new Error('The job has no PCR step');
    return step.nodeId;
  }

  describe('an open draft after a save links its steps (A1)', () => {
    it('links PCR, the only step it can be certain of, and changes no figure', async () => {
      const legacy = await linkedLegacyDraft();
      const expected = [await pcrNodeId(legacy), undefined, undefined];

      const sow = await rawSow(legacy.sowId);
      expect(sow.services.map((l: any) => l.nodeId)).toEqual(expected);
      const newest = (await rawVersions(legacy.sowId)).sort((a, b) => b.versionNumber - a.versionNumber)[0];
      expect(newest.inputs.services.map((l: any) => l.nodeId)).toEqual(expected);

      await expectCoreUnchanged(legacy);
      const state = await sowState(legacy.sowId);
      expectVersionUnchanged(state.currentVersion, legacy);
      expectNotOutOfDate(state);
    });

    openDraftPaths(linkedLegacyDraft);
  });
});
