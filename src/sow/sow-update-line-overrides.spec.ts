import { SOWService } from './sow.service';

/**
 * The job→SOW sync (and every other `update`) rewrites services and pricing.
 * It must keep the SOW's line prices: apply them to the rebuilt lines, and
 * carry the list, and every other stored pricing field, forward.
 */
const pcr = (multiplier: number): any => ({
  _id: 'svc-a',
  serviceId: 'svc-a',
  nodeId: 'node-1',
  name: 'PCR',
  description: '',
  unitCost: 50,
  multiplier,
  cost: 50 * multiplier,
  category: 'molecular-biology',
  pricingDetails: [{ label: 'Reads', quantity: 1, unitPrice: 50, total: 50 }]
});

function harness(stored: { services: any[]; pricing: any }, rebuilt: any[] = []): { service: SOWService; doc: any } {
  const doc: any = { _id: 'sow-1', jobId: 'job-1', ...stored };
  const sowModel: any = {
    findById: () => ({ exec: async () => doc }),
    findByIdAndUpdate: (_id: string, u: any) => ({ exec: async () => Object.assign(doc, u.$set) })
  };
  const jobService: any = { findById: async () => ({ _id: 'job-1', customerCategory: 'INTERNAL_CUSTOMERS' }) };
  // Neither the catalog nor the workflow layer is given a write method: an
  // override that tried to touch either would throw here (behaviour 6).
  const service = new SOWService(sowModel, {} as any, jobService, {} as any, {} as any, {} as any);
  (service as any).transformServices = async (): Promise<any[]> => rebuilt;
  (service as any).getJobForSow = async (): Promise<any> => ({ _id: 'job-1', customerCategory: 'INTERNAL_CUSTOMERS' });
  (service as any).collectSowServiceInputs = async (): Promise<any[]> => [{ id: 'svc-a', nodeId: 'node-1' }];
  return { service, doc };
}

const overridden = { ...pcr(4), unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 };
const list = [{ nodeId: 'node-1', unitCost: 40 }];
const syncInput = { services: [{ id: 'svc-a', nodeId: 'node-1', name: 'PCR', description: '', category: 'molecular-biology', cost: 250 }] } as any;

describe('SOWService.update with line prices', () => {
  it('keeps the edited price when a job change moves the multiplier, in the lines and the totals (9)', async () => {
    const { service, doc } = harness({ services: [overridden], pricing: { baseCost: 160, adjustments: [], totalCost: 160, lineOverrides: list } }, [pcr(5)]);
    await service.update('sow-1', syncInput);
    expect(doc.services[0]).toMatchObject({ unitCost: 40, cost: 200, catalogUnitCost: 50, catalogCost: 250 });
    expect(doc.pricing).toMatchObject({ baseCost: 200, totalCost: 200 });
  });

  it('leaves the list unchanged on any update that rewrites services or pricing (9a, 10)', async () => {
    const { service, doc } = harness({ services: [overridden], pricing: { baseCost: 160, adjustments: [], totalCost: 160, lineOverrides: list } }, [pcr(4)]);
    await service.update('sow-1', syncInput);
    expect(doc.pricing.lineOverrides).toEqual(list);
    await service.update('sow-1', { pricing: { adjustments: [] } } as any);
    expect(doc.pricing.lineOverrides).toEqual(list);
  });

  it('keeps every other stored pricing field too — finding: statement-deposits-and-estimates F1', async () => {
    const { service, doc } = harness({ services: [pcr(4)], pricing: { baseCost: 200, adjustments: [], totalCost: 200, someLaterField: 'kept' } }, [pcr(4)]);
    await service.update('sow-1', syncInput);
    expect(doc.pricing.someLaterField).toBe('kept');
  });

  it('ignores, but keeps, an override whose step left the job — the next save drops it (9)', async () => {
    const stale = [{ nodeId: 'node-gone', unitCost: 1 }];
    const { service, doc } = harness({ services: [pcr(4)], pricing: { baseCost: 200, adjustments: [], totalCost: 200, lineOverrides: stale } }, [pcr(4)]);
    await service.update('sow-1', syncInput);
    expect(doc.services[0]).toEqual(pcr(4));
    expect(doc.pricing.lineOverrides).toEqual(stale);
  });
});

describe('SOWService.liveServiceLines', () => {
  it('prices the job’s current lines with the saved list, so Recalculate keeps it (8)', async () => {
    const { service } = harness({ services: [overridden], pricing: { adjustments: [], lineOverrides: list } }, [pcr(5)]);
    const [line] = await service.liveServiceLines({ _id: 'sow-1', jobId: 'job-1', services: [overridden], pricing: { lineOverrides: list } } as any);
    expect(line).toMatchObject({ unitCost: 40, cost: 200, catalogUnitCost: 50, catalogCost: 250 });
  });
});

describe('SOWService.jobStepIds and linkServiceNodeIds (A1)', () => {
  const unlinked = (): any => {
    const line = pcr(4);
    delete line.nodeId;
    return line;
  };

  it('reads the job’s steps as (serviceId, nodeId), without pricing anything', async () => {
    const { service } = harness({ services: [], pricing: {} });
    expect(await service.jobStepIds({ jobId: 'job-1' } as any)).toEqual([{ serviceId: 'svc-a', nodeId: 'node-1' }]);
  });

  it('reads no steps, so links nothing, when the job cannot be read', async () => {
    const { service } = harness({ services: [], pricing: {} });
    (service as any).getJobForSow = async (): Promise<any> => null;
    expect(await service.jobStepIds({ jobId: 'job-1' } as any)).toEqual([]);
    (service as any).getJobForSow = async (): Promise<any> => {
      throw new Error('job unreadable');
    };
    expect(await service.jobStepIds({ jobId: 'job-1' } as any)).toEqual([]);
  });

  it('writes the step id onto a line it can link, and nothing else (19)', async () => {
    const pricing = { baseCost: 200, adjustments: [], totalCost: 200 };
    const { service, doc } = harness({ services: [unlinked()], pricing: { ...pricing } });
    expect(await service.linkServiceNodeIds('sow-1', [{ serviceId: 'svc-a', nodeId: 'node-1' }])).toBe(true);
    expect(doc.services).toEqual([{ ...unlinked(), nodeId: 'node-1' }]);
    expect(doc.pricing).toEqual(pricing);
  });

  it('writes nothing when no line can be linked', async () => {
    const { service } = harness({ services: [unlinked(), unlinked()], pricing: {} });
    const write = jest.fn();
    (service as any).sowModel.findByIdAndUpdate = write;
    expect(await service.linkServiceNodeIds('sow-1', [{ serviceId: 'svc-a', nodeId: 'node-1' }])).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
