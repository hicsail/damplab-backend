import { SowVersionService } from './sow-version.service';
import { DocumentBlocker, SOW, SOWAdjustmentType } from './sow.model';

function sow(overrides: Partial<SOW> = {}): SOW {
  return {
    sowNumber: 'SOW 001',
    date: new Date('2026-03-01T00:00:00Z'),
    jobId: 'job-1',
    jobName: 'Plasmid prep',
    clientName: 'Jane Rivera',
    clientEmail: 'jane@lab.org',
    clientInstitution: 'Example University',
    scopeOfWork: ['Run NGS'],
    deliverables: ['FASTQ'],
    services: [{ _id: 's1', serviceId: 's1', name: 'NGS', description: 'seq', cost: 350, category: 'molecular-biology' }],
    timeline: { startDate: new Date('2026-03-03T00:00:00Z'), endDate: new Date('2026-03-16T00:00:00Z'), duration: '14 days' },
    resources: { projectManager: 'Courtney Tretheway', projectLead: 'Kristen Sheldon' },
    pricing: { baseCost: 350, adjustments: [], totalCost: 350 },
    ...overrides
  } as unknown as SOW;
}

describe('parseDurationDays', () => {
  const p = SowVersionService.parseDurationDays;

  it('reads the day count out of the free text the old flow stored', () => {
    expect(p('14 days')).toBe(14);
    expect(p('1 day')).toBe(1);
    expect(p('7')).toBe(7);
  });

  it('converts weeks and months', () => {
    expect(p('5 weeks')).toBe(35);
    expect(p('2 months')).toBe(60);
  });

  it('accepts a number', () => {
    expect(p(21)).toBe(21);
  });

  it('falls back to zero on junk rather than NaN', () => {
    expect(p('soon')).toBe(0);
    expect(p(undefined)).toBe(0);
    expect(p(null)).toBe(0);
    expect(p('')).toBe(0);
  });
});

describe('deriveInputs', () => {
  it('turns the single stored timeline into one period', () => {
    const inputs = SowVersionService.deriveInputs(sow(), { customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC' });
    expect(inputs.periods).toHaveLength(1);
    expect(inputs.periods[0].durationDays).toBe(14);
    expect(inputs.periods[0].startDate.toISOString().slice(0, 10)).toBe('2026-03-03');
  });

  it('carries staff, scope, deliverables and pricing across', () => {
    const inputs = SowVersionService.deriveInputs(sow(), null);
    expect(inputs.projectManager).toBe('Courtney Tretheway');
    expect(inputs.scopeOfWork).toEqual(['Run NGS']);
    expect(inputs.services[0]).toMatchObject({ serviceId: 's1', name: 'NGS', cost: 350 });
    expect(inputs.baseCost).toBe(350);
  });

  it('drops SPECIAL_TERM adjustments, which never affected any total', () => {
    const withSpecial = sow({
      pricing: {
        baseCost: 350,
        totalCost: 350,
        adjustments: [
          { _id: 'a1', type: SOWAdjustmentType.SPECIAL_TERM, description: 'Materials returned in 30 days', amount: 75 },
          { _id: 'a2', type: SOWAdjustmentType.ADDITIONAL_COST, description: 'Rush', amount: 120 }
        ]
      }
    } as any);

    const inputs = SowVersionService.deriveInputs(withSpecial, null);
    expect(inputs.adjustments).toHaveLength(1);
    expect(inputs.adjustments[0].type).toBe(SOWAdjustmentType.ADDITIONAL_COST);
  });

  it('survives a SOW with missing optional structures', () => {
    const bare = { jobId: 'j', sowNumber: 'SOW 002' } as unknown as SOW;
    const inputs = SowVersionService.deriveInputs(bare, null);
    expect(inputs.periods).toEqual([]);
    expect(inputs.services).toEqual([]);
    expect(inputs.baseCost).toBe(0);
  });
});

describe('line prices in the derived inputs', () => {
  const pcr = { _id: 's1', serviceId: 's1', nodeId: 'node-1', name: 'PCR', description: '', cost: 200, unitCost: 50, multiplier: 4, category: 'c' };

  it('reads the list off the SOW and prices the lines from it, idempotently over a core that already carries it', () => {
    const list = [{ nodeId: 'node-1', unitCost: 40 }];
    const fresh = SowVersionService.deriveInputs(sow({ services: [pcr], pricing: { baseCost: 160, adjustments: [], totalCost: 160, lineOverrides: list } } as any));
    expect(fresh.lineOverrides).toEqual(list);
    expect(fresh.services[0]).toMatchObject({ nodeId: 'node-1', unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 });
    const applied = SowVersionService.deriveInputs(
      sow({ services: [{ ...pcr, unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 }], pricing: { baseCost: 160, adjustments: [], totalCost: 160, lineOverrides: list } } as any)
    );
    expect(applied.services).toEqual(fresh.services);
  });

  it('reads a SOW written before line prices existed as an empty list', () => {
    expect(SowVersionService.deriveInputs(sow()).lineOverrides).toEqual([]);
  });
});

describe('billingFingerprint', () => {
  const base = SowVersionService.deriveInputs(sow(), { customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC' });

  it('is stable for unchanged billing data', () => {
    const again = SowVersionService.deriveInputs(sow(), { customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC' });
    expect(SowVersionService.billingFingerprint(again)).toBe(SowVersionService.billingFingerprint(base));
  });

  it('changes when a service cost changes', () => {
    const changed = SowVersionService.deriveInputs(
      sow({ services: [{ _id: 's1', serviceId: 's1', name: 'NGS', description: 'seq', cost: 400, category: 'x' }], pricing: { baseCost: 400, adjustments: [], totalCost: 400 } } as any),
      { customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC' }
    );
    expect(SowVersionService.billingFingerprint(changed)).not.toBe(SowVersionService.billingFingerprint(base));
  });

  it('changes when a service is added', () => {
    const changed = SowVersionService.deriveInputs(
      sow({
        services: [
          { _id: 's1', serviceId: 's1', name: 'NGS', description: 'seq', cost: 350, category: 'x' },
          { _id: 's2', serviceId: 's2', name: 'PCR', description: '', cost: 20, category: 'x' }
        ],
        pricing: { baseCost: 370, adjustments: [], totalCost: 370 }
      } as any),
      { customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC' }
    );
    expect(SowVersionService.billingFingerprint(changed)).not.toBe(SowVersionService.billingFingerprint(base));
  });

  it('changes when the pricing category changes', () => {
    const changed = SowVersionService.deriveInputs(sow(), { customerCategory: 'INTERNAL_CUSTOMERS' });
    expect(SowVersionService.billingFingerprint(changed)).not.toBe(SowVersionService.billingFingerprint(base));
  });

  it.each([
    ['reason', { reason: 'Weekend processing' }],
    ['unit amount', { unitAmount: 25 }],
    ['multiplier', { multiplier: 4 }]
  ])('changes when adjustment %s changes without changing its computed amount', (_label, patch) => {
    const adjustment = {
      type: SOWAdjustmentType.ADDITIONAL_COST,
      description: 'Rush handling',
      category: 'DAYS',
      reason: 'Original reason',
      unitAmount: 10,
      multiplier: 2,
      amount: 20
    };
    const before = { ...base, adjustments: [adjustment], totalCost: base.totalCost + 20 };
    const after = { ...before, adjustments: [{ ...adjustment, ...patch }] };

    expect(SowVersionService.billingFingerprint(after as any)).not.toBe(SowVersionService.billingFingerprint(before as any));
  });

  it('ignores changes that do not affect the fee schedule', () => {
    const changed = SowVersionService.deriveInputs(sow({ resources: { projectManager: 'Someone Else', projectLead: 'X' } } as any), { customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC' });
    expect(SowVersionService.billingFingerprint(changed)).toBe(SowVersionService.billingFingerprint(base));
  });

  it('re-fingerprints when only the equipment estimate moves', () => {
    const base2 = { services: [], adjustments: [], baseCost: 350, totalCost: 350, customerCategory: 'INTERNAL_CUSTOMERS' } as any;
    expect(SowVersionService.billingFingerprint({ ...base2, estimatedEquipmentCost: 45 })).not.toBe(SowVersionService.billingFingerprint({ ...base2, estimatedEquipmentCost: 90 }));
  });

  it('does not invent staleness for a document written before the field existed', () => {
    // Line ~987 compares billingFingerprint(liveInputs) with
    // billingFingerprint(version.inputs). A legacy version has no
    // estimatedEquipmentCost, and deriveInputs reads none off a SOW whose
    // pricing predates it — both sides must hash the same "0.00", or every
    // legacy SOW in the lab lights up its stale banner on deploy.
    const base2 = { services: [], adjustments: [], baseCost: 350, totalCost: 350, customerCategory: 'INTERNAL_CUSTOMERS' } as any;
    expect(SowVersionService.billingFingerprint({ ...base2, estimatedEquipmentCost: undefined })).toBe(SowVersionService.billingFingerprint(base2));
    expect(SowVersionService.billingFingerprint({ ...base2, estimatedEquipmentCost: 0 })).toBe(SowVersionService.billingFingerprint(base2));
  });
});

describe('version number encoding', () => {
  it('encodes major/minor into a single number, ordered exactly like major.minor would be', () => {
    expect(SowVersionService.encodeVersionNumber(0, 1)).toBe(1);
    expect(SowVersionService.encodeVersionNumber(0, 2)).toBe(2);
    expect(SowVersionService.encodeVersionNumber(1, 0)).toBe(1000);
    expect(SowVersionService.encodeVersionNumber(1, 2)).toBe(1002);
    expect(SowVersionService.encodeVersionNumber(2, 0)).toBe(2000);

    const encoded = [
      SowVersionService.encodeVersionNumber(0, 1),
      SowVersionService.encodeVersionNumber(0, 2),
      SowVersionService.encodeVersionNumber(1, 0),
      SowVersionService.encodeVersionNumber(1, 2),
      SowVersionService.encodeVersionNumber(2, 0)
    ];
    expect([...encoded].sort((a, b) => a - b)).toEqual(encoded);
  });

  it('decodes back to the major/minor it was built from', () => {
    expect(SowVersionService.decodeVersionNumber(1)).toEqual({ major: 0, minor: 1 });
    expect(SowVersionService.decodeVersionNumber(1002)).toEqual({ major: 1, minor: 2 });
    expect(SowVersionService.decodeVersionNumber(2000)).toEqual({ major: 2, minor: 0 });
  });

  it('formats the human label as major.minor', () => {
    expect(SowVersionService.displayVersionLabel(1)).toBe('0.1');
    expect(SowVersionService.displayVersionLabel(1000)).toBe('1.0');
    expect(SowVersionService.displayVersionLabel(1002)).toBe('1.2');
  });
});

/**
 * The preview query is the third place a calculated value is produced, and the
 * one that fires every time the editor opens. SowEditorModal applies what it
 * returns to any section the staff member has not overridden by hand — so if it
 * answered with today's block, opening a draft would silently adopt an edited
 * block across the whole document, and the next save would stamp every one of
 * those sections "Edited" for a change nobody made.
 */
describe('previewCalculatedValues — prose blocks', () => {
  function harness(
    storedFields: Array<{ key: string; calculatedValue: string }>,
    blocks: Record<string, string>,
    storedOverrides: Partial<SOW> = {},
    jobSteps: Array<{ serviceId: string; nodeId: string }> = [],
    storedVersionInputs?: unknown
  ): SowVersionService {
    const stored = sow(storedOverrides);
    (stored as any)._id = 'sow-1';
    (stored as any).currentVersionNumber = 1;

    const storedVersion = {
      versionNumber: 1,
      fields: storedFields.map((f) => ({ ...f, value: f.calculatedValue, isOverridden: false, isEnabled: true })),
      ...(storedVersionInputs ? { inputs: storedVersionInputs } : {})
    };
    const versionModel: any = {
      findOne: () => ({
        exec: async () => storedVersion,
        sort: () => ({ exec: async () => storedVersion })
      })
    };
    const sowModel: any = { findById: () => ({ exec: async () => stored }) };
    const sowService: any = {
      getJobForSow: async () => ({ customerCategory: 'EXTERNAL_CUSTOMER_ACADEMIC', jobId: '1234' }),
      jobStepIds: async () => jobSteps,
      // The catalog as it stands now, as `liveServices` renders it — deliberately
      // different from the $350 stored core so the two are distinguishable.
      liveServiceLines: async () => [{ _id: 's1', serviceId: 's1', name: 'NGS', description: 'seq', cost: 1000, unitCost: 1000, category: 'molecular-biology' }]
    };
    const presetService: any = { defaultTextByKey: async () => blocks };
    const activityService: any = { createEventIdempotent: async () => undefined };
    // Required now, rather than @Optional(): a missing wiring used to degrade
    // silently into "no accepted source", which blocked every SOW.
    const jobVersionService: any = { getContentVersion: async () => null, getLatestContentVersion: async () => null };

    const commentService: any = { createIdempotent: async () => undefined };

    const notificationDispatch: any = { dispatch: () => undefined };

    return new SowVersionService(versionModel, sowModel, sowService, presetService, activityService, jobVersionService, commentService, notificationDispatch);
  }

  const valueFor = (rows: Array<{ key: string; calculatedValue: string }>, key: string): string | undefined => rows.find((r) => r.key === key)?.calculatedValue;

  it('previews a draft price on a line it links for the first time (A1)', async () => {
    const legacyCore = { services: [{ _id: 's1', serviceId: 's1', name: 'NGS', description: 'seq', cost: 350, unitCost: 350, multiplier: 1, category: 'molecular-biology' }] } as any;
    const service = harness([], {}, legacyCore, [{ serviceId: 's1', nodeId: 'node-1' }]);
    const rows = await service.previewCalculatedValues('sow-1', { lineOverrides: [{ nodeId: 'node-1', unitCost: 300 }] });
    expect(valueFor(rows, 'feeSchedule')).toContain('- NGS — $300.00');
    expect(valueFor(rows, 'feeSchedule')).toContain('Total: $300.00');
  });

  it('previews a draft price on the carried-forward lines of a version whose lines have no ids (A1, D9)', async () => {
    // The Fee Schedule is carried from the current version, not the core, so the link has to reach those lines.
    const core = { services: [{ _id: 's1', serviceId: 's1', name: 'NGS', description: 'seq', cost: 350, unitCost: 350, multiplier: 1, category: 'molecular-biology' }] } as any;
    const carried = { services: [{ serviceId: 's1', name: 'NGS', description: 'seq', cost: 400, unitCost: 400, multiplier: 1, category: 'molecular-biology' }], adjustments: [] };
    const service = harness([], {}, core, [{ serviceId: 's1', nodeId: 'node-1' }], carried);
    const rows = await service.previewCalculatedValues('sow-1', { lineOverrides: [{ nodeId: 'node-1', unitCost: 300 }] });
    expect(valueFor(rows, 'feeSchedule')).toContain('- NGS — $300.00');
    expect(valueFor(rows, 'feeSchedule')).toContain('Total: $300.00');
    expect(valueFor(rows, 'feeSchedule')).not.toContain('$400.00');
  });

  it('answers with the snapshot the SOW was generated from, not the edited block', async () => {
    const service = harness([{ key: 'invoiceProcedures', calculatedValue: 'Original wording.' }], { invoiceProcedures: 'Rewritten wording.' });

    const rows = await service.previewCalculatedValues('sow-1', {});

    expect(valueFor(rows, 'invoiceProcedures')).toBe('Original wording.');
  });

  it('uses the current block for a prose section the stored version has never had', async () => {
    const service = harness([], { invoiceProcedures: 'Fresh wording.' });

    const rows = await service.previewCalculatedValues('sow-1', {});

    expect(valueFor(rows, 'invoiceProcedures')).toBe('Fresh wording.');
  });

  it('keeps recomputing the calculated sections', async () => {
    const service = harness([{ key: 'engagementResources', calculatedValue: 'stale text' }], {});

    const rows = await service.previewCalculatedValues('sow-1', { projectManager: 'New Manager', projectLead: 'Kristen Sheldon' });

    expect(valueFor(rows, 'engagementResources')).toContain('New Manager');
    expect(valueFor(rows, 'feeSchedule')).toContain('$350.00');
  });

  /**
   * Recalculate previews what a refreshing save would store. The save re-syncs
   * the billing core from the catalog first, so the preview must price live too
   * — reading `sow.services` left the text quoting a core that only a workflow
   * edit or a category change rewrites, while the editor's rows already showed
   * the catalog's current price. Cancel-then-recalculate was the visible case.
   */
  it('prices the Fee Schedule live from the catalog when the preview is a Recalculate', async () => {
    const service = harness([], {});

    const rows = await service.previewCalculatedValues('sow-1', { refreshFeeSchedule: true });

    expect(valueFor(rows, 'feeSchedule')).toContain('$1,000.00');
    expect(valueFor(rows, 'feeSchedule')).not.toContain('$350.00');
  });

  it('previews the Fee Schedule at a draft line price before it is saved', async () => {
    const service = harness([], {}, {
      services: [{ _id: 's1', serviceId: 's1', nodeId: 'node-1', name: 'NGS', description: 'seq', cost: 350, unitCost: 350, multiplier: 1, category: 'molecular-biology' }]
    } as any);
    const rows = await service.previewCalculatedValues('sow-1', { lineOverrides: [{ nodeId: 'node-1', unitCost: 300 }] });
    expect(valueFor(rows, 'feeSchedule')).toContain('- NGS — $300.00');
    expect(valueFor(rows, 'feeSchedule')).toContain('Total: $300.00');
    expect(valueFor(rows, 'feeSchedule')).not.toContain('$350.00');
  });

  it('keeps quoting the stored core when the preview is not a Recalculate', async () => {
    const service = harness([], {});

    const rows = await service.previewCalculatedValues('sow-1', { refreshFeeSchedule: false });

    expect(valueFor(rows, 'feeSchedule')).toContain('$350.00');
  });
});

/**
 * The job-owned half of the billing core — what the accept-before-send gate
 * compares. Adjustments are excluded on purpose: staff author those on the
 * document and must be able to change them without re-opening the customer's
 * agreement to the spec.
 */
describe('jobBillingFingerprint', () => {
  it('encodes a line as serviceId:name:cost:unitCost:multiplier, the exact format already stamped on accepted jobs', () => {
    // Pinned, not merely exercised. `acceptedBillingFingerprint` is a stored
    // string compared against a freshly computed one, so any change to this
    // format makes every in-flight accepted job report drift it does not have
    // and locks its SOW from being sent. See the note in SOWService.jobBillingFingerprint
    // on why the line total is fed into the unitCost slot.
    expect(SowVersionService.jobBillingFingerprint([{ serviceId: 's1', name: 'PCR', cost: 350, unitCost: 350, multiplier: undefined }], 'INTERNAL_CUSTOMERS')).toBe(
      's1:PCR:350.00:350.00:#INTERNAL_CUSTOMERS'
    );
  });

  const services = [{ serviceId: 's1', name: 'PCR', cost: 350, unitCost: 5, multiplier: 70 }];

  it('is stable for the same services and category', () => {
    expect(SowVersionService.jobBillingFingerprint(services, 'INTERNAL_CUSTOMERS')).toBe(SowVersionService.jobBillingFingerprint([{ ...services[0] }], 'INTERNAL_CUSTOMERS'));
  });

  it('moves when a unit price moves', () => {
    expect(SowVersionService.jobBillingFingerprint([{ ...services[0], unitCost: 6, cost: 420 }], 'INTERNAL_CUSTOMERS')).not.toBe(
      SowVersionService.jobBillingFingerprint(services, 'INTERNAL_CUSTOMERS')
    );
  });

  it('moves when the multiplier moves, even though the line total is unchanged', () => {
    expect(SowVersionService.jobBillingFingerprint([{ ...services[0], unitCost: 10, multiplier: 35 }], 'INTERNAL_CUSTOMERS')).not.toBe(
      SowVersionService.jobBillingFingerprint(services, 'INTERNAL_CUSTOMERS')
    );
  });

  it('moves when the pricing category moves', () => {
    expect(SowVersionService.jobBillingFingerprint(services, 'EXTERNAL_CUSTOMER_MARKET')).not.toBe(SowVersionService.jobBillingFingerprint(services, 'INTERNAL_CUSTOMERS'));
  });

  it('computes for a job with no service lines at all — acceptance routinely precedes the SOW', () => {
    expect(() => SowVersionService.jobBillingFingerprint(null, null)).not.toThrow();
    expect(SowVersionService.jobBillingFingerprint(null, null)).toBe(SowVersionService.jobBillingFingerprint([], null));
  });

  it('is not tripped by an adjustment, which billingFingerprint does notice', () => {
    const base = { services, adjustments: [], baseCost: 350, totalCost: 350, customerCategory: 'INTERNAL_CUSTOMERS' } as any;
    const withAdjustment = { ...base, adjustments: [{ type: 'DISCOUNT', description: 'Academic', amount: 50 }], totalCost: 300 } as any;

    expect(SowVersionService.jobBillingFingerprint(withAdjustment.services, withAdjustment.customerCategory)).toBe(SowVersionService.jobBillingFingerprint(base.services, base.customerCategory));
    expect(SowVersionService.billingFingerprint(withAdjustment)).not.toBe(SowVersionService.billingFingerprint(base));
  });
});

/**
 * A SOW version is a static record. Its Fee Schedule figures carry forward
 * untouched — a staff member editing prose must not silently reprice the
 * document — and move only when staff explicitly refresh them.
 */
const EQUIP = 'Plate reader — 10 hrs/wk x 4 wks (estimate; billed on actual hours)';

describe('feeScheduleInputs', () => {
  const live: any = {
    services: [{ serviceId: 's1', name: 'PCR', cost: 420, unitCost: 6, multiplier: 70 }],
    adjustments: [],
    customerCategory: 'EXTERNAL_CUSTOMER_MARKET'
  };
  const previous: any = {
    services: [{ serviceId: 's1', name: 'PCR', cost: 350, unitCost: 5, multiplier: 70 }],
    adjustments: [],
    customerCategory: 'INTERNAL_CUSTOMERS'
  };

  it('carries the previous version forward when staff did not refresh', () => {
    const out = SowVersionService.feeScheduleInputs(live, previous, false);

    expect(out.services).toEqual(previous.services);
    expect(out.customerCategory).toBe('INTERNAL_CUSTOMERS');
    expect(out.baseCost).toBe(350);
  });

  it('takes the job figures when staff refreshed', () => {
    const out = SowVersionService.feeScheduleInputs(live, previous, true);

    expect(out.services).toEqual(live.services);
    expect(out.customerCategory).toBe('EXTERNAL_CUSTOMER_MARKET');
    expect(out.baseCost).toBe(420);
  });

  it('prices carried-forward lines at the document’s current list, before the totals', () => {
    const prev = { ...previous, services: [{ ...previous.services[0], nodeId: 'node-1' }] };
    const out = SowVersionService.feeScheduleInputs({ ...live, lineOverrides: [{ nodeId: 'node-1', unitCost: 4 }] }, prev, false);
    expect(out.services[0]).toMatchObject({ unitCost: 4, cost: 280, catalogUnitCost: 5, catalogCost: 350 });
    expect(out.baseCost).toBe(280);
    expect(out.totalCost).toBe(280);
  });

  it('keeps the list through a Recalculate, at the job’s current multiplier (8)', () => {
    const liveWithId = { ...live, services: [{ serviceId: 's1', nodeId: 'node-1', name: 'PCR', cost: 480, unitCost: 6, multiplier: 80 }], lineOverrides: [{ nodeId: 'node-1', unitCost: 4 }] };
    expect(SowVersionService.feeScheduleInputs(liveWithId, previous, true).services[0]).toMatchObject({ unitCost: 4, cost: 320 });
  });

  it('takes the job figures for a first version, which has nothing to carry', () => {
    expect(SowVersionService.feeScheduleInputs(live, null, false).services).toEqual(live.services);
  });

  it('takes the job figures when the previous version has no lines — a migrated record, not a free job', () => {
    expect(SowVersionService.feeScheduleInputs(live, { ...previous, services: [] }, false).services).toEqual(live.services);
    expect(SowVersionService.feeScheduleInputs(live, { ...previous, services: undefined }, false).services).toEqual(live.services);
  });

  it('recomputes the total from the carried base and the document’s current adjustments', () => {
    const withDiscount = { ...live, adjustments: [{ type: 'DISCOUNT', amount: 50 }] } as any;
    const out = SowVersionService.feeScheduleInputs(withDiscount, previous, false);

    // Base is the carried-forward 350, not the job's 420; the discount is current.
    expect(out.baseCost).toBe(350);
    expect(out.totalCost).toBe(300);
  });

  it('leaves the carried figures alone when only an adjustment changed', () => {
    const before = SowVersionService.feeScheduleInputs(live, previous, false);
    const after = SowVersionService.feeScheduleInputs({ ...live, adjustments: [{ type: 'ADDITIONAL_COST', amount: 25 }] } as any, previous, false);

    expect(after.services).toEqual(before.services);
    expect(after.baseCost).toBe(before.baseCost);
    expect(after.totalCost).toBe(375);
  });

  it('freezes the contracted subtotal, and the estimate beside it', () => {
    const live2 = {
      services: [
        { serviceId: 's1', name: 'PCR', description: '', cost: 350 },
        { serviceId: 'e1', name: 'Plate reader', description: EQUIP, cost: 45 }
      ],
      adjustments: []
    } as any;
    const out = SowVersionService.feeScheduleInputs(live2, null, true);
    expect(out.baseCost).toBe(350);
    expect(out.estimatedEquipmentCost).toBe(45);
    expect(out.totalCost).toBe(350);
  });

  it('carries both figures forward from the previous version when not refreshing', () => {
    const live2: any = {
      services: [{ serviceId: 's1', name: 'PCR', description: '', cost: 500 }],
      adjustments: [],
      customerCategory: 'EXTERNAL_CUSTOMER_MARKET'
    };
    const previous2: any = {
      services: [
        { serviceId: 's1', name: 'PCR', description: '', cost: 350 },
        { serviceId: 'e1', name: 'Plate reader', description: EQUIP, cost: 45 }
      ],
      adjustments: [],
      customerCategory: 'INTERNAL_CUSTOMERS'
    };

    const out = SowVersionService.feeScheduleInputs(live2, previous2, false);

    expect(out.baseCost).toBe(350);
    expect(out.estimatedEquipmentCost).toBe(45);
    expect(out.totalCost).toBe(350);
  });
});

describe('contract lifecycle blocker guidance', () => {
  it.each([DocumentBlocker.ACCEPTED_SOURCE_UNAVAILABLE])('gives the complete fail-closed repair sequence for %s', (blocker) => {
    const message = SowVersionService.blockerMessage([blocker]);

    expect(message).toMatch(/Re-accept/i);
    expect(message).toMatch(/save a new SOW draft/i);
    expect(message).toMatch(/reissue/i);
  });

  it('reports the first blocker because blocker order is the repair order', () => {
    expect(SowVersionService.blockerMessage([DocumentBlocker.NOT_ACCEPTED, DocumentBlocker.DOCUMENT_STALE])).toMatch(/^Accept this job/);
  });

  it('tells staff to revert to the signed version when a draft sits above it', () => {
    expect(SowVersionService.blockerMessage([DocumentBlocker.UNSENT_DRAFT])).toMatch(/Revert to the signed version/);
  });
});

describe('node ids and fingerprints (19)', () => {
  const line = { serviceId: 's1', name: 'PCR', cost: 200, unitCost: 50, multiplier: 4 };

  it('leaves both fingerprints unchanged when lines gain node ids', () => {
    const withIds = [{ ...line, nodeId: 'n0' }];
    expect(SowVersionService.jobBillingFingerprint(withIds as any, 'INTERNAL_CUSTOMERS')).toBe(SowVersionService.jobBillingFingerprint([line] as any, 'INTERNAL_CUSTOMERS'));
    const base = { adjustments: [], baseCost: 200, totalCost: 200, estimatedEquipmentCost: 0, customerCategory: 'INTERNAL_CUSTOMERS' } as any;
    expect(SowVersionService.billingFingerprint({ ...base, services: withIds })).toBe(SowVersionService.billingFingerprint({ ...base, services: [line] }));
  });

  it('projects the node id and catalog figures onto version lines', () => {
    const [projected] = SowVersionService.toServiceLines([
      { _id: 's1', serviceId: 's1', nodeId: 'n0', name: 'PCR', description: '', cost: 160, unitCost: 40, multiplier: 4, category: 'c', catalogUnitCost: 50, catalogCost: 200 }
    ] as any);
    expect(projected).toMatchObject({ nodeId: 'n0', catalogUnitCost: 50, catalogCost: 200 });
  });

  it('leaves nodeId and the catalog figures absent, not undefined, on a line that has none (F10)', () => {
    const [projected] = SowVersionService.toServiceLines([{ _id: 's1', serviceId: 's1', name: 'PCR', description: '', cost: 200, unitCost: 50, multiplier: 4, category: 'c' }] as any);
    for (const key of ['nodeId', 'catalogUnitCost', 'catalogCost']) expect(key in projected).toBe(false);
  });
});
