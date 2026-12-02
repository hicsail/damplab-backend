import { SOWService } from './sow.service';

/**
 * Writing a document's adjustment edits back to the billing core.
 *
 * Service lines are deliberately absent from this path. Their figures come from
 * the job spec — what the customer proposed and the lab accepted — and are
 * refreshed by the workflow sync (see job.resolver's collectSowServiceInputs).
 * The document alters what it bills by adding a DISCOUNT or ADDITIONAL_COST,
 * which the customer sees as its own line with its own reason, never by
 * rewriting a price they already agreed to.
 */

interface Harness {
  service: SOWService;
  sowDoc: any;
  /** The `$set` of the most recent write; null until one happens. */
  lastSet: () => any;
}

function harness(
  services: Array<{ serviceId: string; nodeId?: string; name?: string; description?: string; cost: number; unitCost?: number; multiplier?: number }>,
  pricing: any = { adjustments: [] }
): Harness {
  const sowDoc: any = {
    services: services.map((s) => ({ ...s, name: s.name ?? s.serviceId, description: s.description ?? '' })),
    pricing
  };

  let lastSet: any = null;
  const sowModel: any = {
    findById: () => ({ exec: async () => sowDoc }),
    findByIdAndUpdate: (_id: string, update: any): { exec: () => Promise<any> } => ({
      exec: async (): Promise<any> => {
        lastSet = update.$set;
        // Mirrors the real update: `services` is in the $set only when the
        // save sends a line-price list (behaviour 5).
        if (update.$set.services !== undefined) sowDoc.services = update.$set.services;
        sowDoc.pricing = update.$set.pricing;
        return sowDoc;
      }
    })
  };

  const service = new SOWService(sowModel, {} as any, {} as any, {} as any, {} as any, {} as any);
  return { service, sowDoc, lastSet: () => lastSet };
}

describe('applyDocumentBilling', () => {
  describe('service lines are owned by the job, not the document', () => {
    it('leaves every service line untouched', async () => {
      const { service, sowDoc } = harness([
        { serviceId: 'pcr', cost: 350, unitCost: 5, multiplier: 70 },
        { serviceId: 'gel', cost: 20, unitCost: 20, multiplier: 1 }
      ]);

      await service.applyDocumentBilling('sow-1', {
        adjustments: [{ type: 'ADDITIONAL_COST', description: 'Rush', amount: 100 }] as any
      });

      expect(sowDoc.services[0]).toMatchObject({ cost: 350, unitCost: 5, multiplier: 70 });
      expect(sowDoc.services[1]).toMatchObject({ cost: 20, unitCost: 20, multiplier: 1 });
    });

    // Since line prices became editable, `services` is written exactly when a
    // line-price list is sent (behaviour 5); every other save leaves it out.
    it('puts no services in the update when the save sends no line prices', async () => {
      const sowDoc: any = { services: [{ serviceId: 'pcr', name: 'PCR', description: '', cost: 350 }], pricing: { adjustments: [] } };
      let seen: any = null;
      const sowModel: any = {
        findById: () => ({ exec: async () => sowDoc }),
        findByIdAndUpdate: (_id: string, update: any): { exec: () => Promise<any> } => ({
          exec: async (): Promise<any> => {
            seen = update.$set;
            return sowDoc;
          }
        })
      };
      const service = new SOWService(sowModel, {} as any, {} as any, {} as any, {} as any, {} as any);

      await service.applyDocumentBilling('sow-1', { adjustments: [] as any });

      expect(seen).not.toBeNull();
      expect(seen.services).toBeUndefined();
    });

    it('still derives baseCost from the stored service lines', async () => {
      const { service, sowDoc } = harness([
        { serviceId: 'pcr', cost: 350 },
        { serviceId: 'gel', cost: 20 }
      ]);

      await service.applyDocumentBilling('sow-1', { adjustments: [] as any });

      expect(sowDoc.pricing.baseCost).toBe(370);
      expect(sowDoc.pricing.totalCost).toBe(370);
    });

    it('keeps each line at its own cost when the same service appears twice', async () => {
      const { service, sowDoc } = harness([
        { serviceId: 'pcr', cost: 350 }, // 70 runs
        { serviceId: 'pcr', cost: 5 } // 1 run
      ]);

      await service.applyDocumentBilling('sow-1', { adjustments: [] as any });

      expect(sowDoc.services[0].cost).toBe(350);
      expect(sowDoc.services[1].cost).toBe(5);
      expect(sowDoc.pricing.baseCost).toBe(355);
    });
  });

  describe('adjustments', () => {
    it('leaves the stored adjustments alone when none are sent', async () => {
      const { service, sowDoc } = harness([{ serviceId: 'pcr', cost: 350 }]);
      sowDoc.pricing.adjustments = [{ type: 'ADDITIONAL_COST', description: 'Kept', amount: 50 }];

      await service.applyDocumentBilling('sow-1', {});

      expect(sowDoc.pricing.adjustments).toEqual([{ type: 'ADDITIONAL_COST', description: 'Kept', amount: 50 }]);
      expect(sowDoc.pricing.totalCost).toBe(400);
    });

    /**
     * The client's `amount` is never trusted where it can be derived, because
     * that figure is what invoices bill from (invoice.service.ts prorates it)
     * long after the document is saved.
     */
    it('derives the figure from the unit amount and multiplier, ignoring the amount sent with them', async () => {
      const { service, sowDoc } = harness([{ serviceId: 'pcr', cost: 350 }]);

      await service.applyDocumentBilling('sow-1', {
        adjustments: [{ type: 'ADDITIONAL_COST', description: 'Staff time', amount: 1, unitAmount: 120, multiplier: 14, category: 'DAYS' }] as any
      });

      expect(sowDoc.pricing.adjustments[0]).toMatchObject({ amount: 1680, unitAmount: 120, multiplier: 14, category: 'DAYS' });
      expect(sowDoc.pricing.totalCost).toBe(2030);
    });

    it('treats an adjustment with no multiplier as multiplying by one', async () => {
      const { service, sowDoc } = harness([{ serviceId: 'pcr', cost: 350 }]);

      await service.applyDocumentBilling('sow-1', {
        adjustments: [{ type: 'DISCOUNT', description: 'Academic', amount: 0, unitAmount: 75, category: 'SERVICE' }] as any
      });

      expect(sowDoc.pricing.adjustments[0].amount).toBe(75);
      expect(sowDoc.pricing.totalCost).toBe(275);
    });

    it('writes a bare amount through for an adjustment that carries no unit amount', async () => {
      const { service, sowDoc } = harness([{ serviceId: 'pcr', cost: 350 }]);

      await service.applyDocumentBilling('sow-1', {
        adjustments: [{ type: 'ADDITIONAL_COST', description: 'Rush', amount: 120 }] as any
      });

      expect(sowDoc.pricing.adjustments[0].amount).toBe(120);
      expect(sowDoc.pricing.adjustments[0].unitAmount).toBeUndefined();
      expect(sowDoc.pricing.totalCost).toBe(470);
    });
  });

  describe('line prices', () => {
    const lines = [
      { serviceId: 'pcr', nodeId: 'node-1', cost: 200, unitCost: 50, multiplier: 4 },
      { serviceId: 'gel', nodeId: 'node-2', cost: 20, unitCost: 20, multiplier: 1 }
    ];

    it('writes the list, prices the matching line from it and recomputes the totals (5)', async () => {
      const { service, sowDoc } = harness(lines);
      await service.applyDocumentBilling('sow-1', { lineOverrides: [{ nodeId: 'node-1', unitCost: 40 }] });
      expect(sowDoc.services[0]).toMatchObject({ unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 });
      expect(sowDoc.services[1]).toMatchObject({ cost: 20, unitCost: 20 });
      expect(sowDoc.pricing).toMatchObject({ baseCost: 180, totalCost: 180, lineOverrides: [{ nodeId: 'node-1', unitCost: 40 }] });
    });

    it('restores the catalog figures exactly when the list no longer names the line (7)', async () => {
      const { service, sowDoc } = harness([{ ...lines[0], cost: 160, unitCost: 40, catalogUnitCost: 50, catalogCost: 200 } as any], {
        adjustments: [],
        lineOverrides: [{ nodeId: 'node-1', unitCost: 40 }]
      });
      await service.applyDocumentBilling('sow-1', { lineOverrides: [] });
      expect(sowDoc.services[0]).toMatchObject({ unitCost: 50, cost: 200 });
      expect('catalogUnitCost' in sowDoc.services[0]).toBe(false);
      expect(sowDoc.pricing.lineOverrides).toEqual([]);
    });

    it('drops an override whose step is no longer on the document, leaving lines and totals unchanged (9)', async () => {
      const { service, sowDoc, lastSet } = harness(lines);
      const before = JSON.parse(JSON.stringify(sowDoc.services));
      await service.applyDocumentBilling('sow-1', { lineOverrides: [{ nodeId: 'node-gone', unitCost: 1 }] });
      expect(sowDoc.services).toEqual(before);
      expect(lastSet().services).toBeUndefined();
      expect(sowDoc.pricing).toMatchObject({ baseCost: 220, totalCost: 220 });
      expect(sowDoc.pricing.lineOverrides).toBeUndefined();
    });

    it('drops a stored override whose step left the document, restoring nothing else (9)', async () => {
      const { service, sowDoc } = harness(lines, { adjustments: [], lineOverrides: [{ nodeId: 'node-gone', unitCost: 1 }] });
      await service.applyDocumentBilling('sow-1', { lineOverrides: [{ nodeId: 'node-gone', unitCost: 1 }] });
      expect(sowDoc.pricing.lineOverrides).toEqual([]);
      expect(sowDoc.pricing.baseCost).toBe(220);
    });

    it('never prices an equipment-use line from an override for its node (F10)', async () => {
      const equipment = { serviceId: 'eq', nodeId: 'node-eq', description: 'Confocal — 10 hrs/wk x 2 wks (estimate; billed on actual hours)', cost: 600, unitCost: 30, multiplier: 20 };
      const { service, sowDoc } = harness([lines[0], equipment]);
      await service.applyDocumentBilling('sow-1', {
        lineOverrides: [
          { nodeId: 'node-eq', unitCost: 1 },
          { nodeId: 'node-1', unitCost: 40 }
        ]
      });
      expect(sowDoc.services[1]).toMatchObject({ cost: 600, unitCost: 30 });
      expect('catalogUnitCost' in sowDoc.services[1]).toBe(false);
      expect(sowDoc.services[0]).toMatchObject({ cost: 160 });
    });

    describe('writes only what changed (F12)', () => {
      const edited = { ...lines[0], cost: 160, unitCost: 40, catalogUnitCost: 50, catalogCost: 200 };

      it('writes no services and no lineOverrides to a SOW whose pricing has none, when an empty list is sent', async () => {
        const { service, sowDoc, lastSet } = harness(lines);
        await service.applyDocumentBilling('sow-1', { adjustments: [] as any, lineOverrides: [] });
        expect(lastSet().services).toBeUndefined();
        expect('lineOverrides' in lastSet().pricing).toBe(false);
        expect('lineOverrides' in sowDoc.pricing).toBe(false);
      });

      it('writes no services when the sent list matches the lines already priced, and does not restamp the list', async () => {
        const { service, lastSet } = harness([edited, lines[1]], { adjustments: [], lineOverrides: [{ nodeId: 'node-1', unitCost: 40 }] });
        await service.applyDocumentBilling('sow-1', { lineOverrides: [{ nodeId: 'node-1', unitCost: 40 }] });
        expect(lastSet().services).toBeUndefined();
        expect(lastSet().pricing.lineOverrides).toEqual([{ nodeId: 'node-1', unitCost: 40 }]);
      });

      it('writes neither for a reordered but equal list', async () => {
        const two = [{ ...edited }, { ...lines[1], cost: 10, unitCost: 10, catalogUnitCost: 20, catalogCost: 20 }];
        const stored = [
          { nodeId: 'node-1', unitCost: 40 },
          { nodeId: 'node-2', unitCost: 10 }
        ];
        const { service, lastSet, sowDoc } = harness(two, { adjustments: [], lineOverrides: stored });
        await service.applyDocumentBilling('sow-1', { lineOverrides: [stored[1], stored[0]] });
        expect(lastSet().services).toBeUndefined();
        expect(sowDoc.pricing.lineOverrides).toEqual(stored);
      });

      it('writes both, sorted by node id, for a changed price', async () => {
        const { service, sowDoc, lastSet } = harness([edited, lines[1]], { adjustments: [], lineOverrides: [{ nodeId: 'node-1', unitCost: 40 }] });
        await service.applyDocumentBilling('sow-1', {
          lineOverrides: [
            { nodeId: 'node-2', unitCost: 5 },
            { nodeId: 'node-1', unitCost: 30 }
          ]
        });
        expect(lastSet().services).toBeDefined();
        expect(sowDoc.services[0]).toMatchObject({ unitCost: 30, cost: 120, catalogUnitCost: 50 });
        expect(sowDoc.pricing.lineOverrides).toEqual([
          { nodeId: 'node-1', unitCost: 30 },
          { nodeId: 'node-2', unitCost: 5 }
        ]);
      });
    });

    it('keeps the stored list and lines when no list is sent', async () => {
      const stored = [{ nodeId: 'node-1', unitCost: 40 }];
      const { service, sowDoc } = harness([{ ...lines[0], cost: 160, unitCost: 40, catalogUnitCost: 50, catalogCost: 200 } as any], { adjustments: [], lineOverrides: stored });
      await service.applyDocumentBilling('sow-1', { adjustments: [] as any });
      expect(sowDoc.pricing.lineOverrides).toEqual(stored);
      expect(sowDoc.services[0].cost).toBe(160);
    });
  });
});
