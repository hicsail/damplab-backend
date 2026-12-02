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
    findByIdAndUpdate: (_id: string, u: any) => ({ exec: async () => Object.assign(doc, u.$set) }),
    // The per-index link write: honours dotted `services.<i>.<field>` paths in the filter and the $set.
    findOneAndUpdate: (filter: any, u: any) => ({
      exec: async (): Promise<any> => {
        const read = (path: string): unknown => path.split('.').reduce((v: any, k) => (v == null ? undefined : v[k]), doc);
        const holds = Object.entries(filter).every(([path, want]) => (want === null ? read(path) == null : read(path) === want));
        if (!holds) return null;
        for (const [path, value] of Object.entries(u.$set)) {
          const keys = path.split('.');
          const last = keys.pop() as string;
          keys.reduce((v: any, k) => v[k], doc)[last] = value;
        }
        return doc;
      }
    })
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

describe('SOWService.update and equipment-use lines (F10)', () => {
  const equipment = {
    _id: 'svc-eq',
    serviceId: 'svc-eq',
    nodeId: 'node-eq',
    name: 'Confocal',
    description: 'Confocal — 10 hrs/wk x 2 wks (estimate; billed on actual hours)',
    unitCost: 30,
    multiplier: 20,
    cost: 600,
    category: 'equipment'
  };

  it('never prices an equipment-use line from a stored override for its node', async () => {
    const stored = [
      { nodeId: 'node-eq', unitCost: 1 },
      { nodeId: 'node-1', unitCost: 40 }
    ];
    const { service, doc } = harness({ services: [overridden, equipment], pricing: { baseCost: 160, adjustments: [], totalCost: 160, lineOverrides: stored } }, [pcr(4), { ...equipment }]);
    await service.update('sow-1', syncInput);
    expect(doc.services[1]).toEqual(equipment);
    expect(doc.services[0]).toMatchObject({ unitCost: 40, cost: 160 });
    expect(doc.pricing).toMatchObject({ baseCost: 160, estimatedEquipmentCost: 600 });
  });
});

describe('SOWService.transformServices (F10)', () => {
  it('carries the node id through, and adds no key when the input has none', async () => {
    const dampLabServices: any = { findOne: async () => ({ _id: 'svc-a', isDeleted: false, price: 50 }) };
    const service = new SOWService({} as any, dampLabServices, {} as any, {} as any, {} as any, {} as any);
    const base = { id: 'svc-a', name: 'PCR', description: '', category: 'c', cost: 200, formData: [] };
    const [linked, bare] = await (service as any).transformServices([{ ...base, nodeId: 'node-1' }, base]);
    expect(linked.nodeId).toBe('node-1');
    expect('nodeId' in bare).toBe(false);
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
    (service as any).sowModel.findOneAndUpdate = write;
    expect(await service.linkServiceNodeIds('sow-1', [{ serviceId: 'svc-a', nodeId: 'node-1' }])).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('sets only the node id of each line it linked, naming no other field (F7)', async () => {
    const gel = { ...pcr(1), serviceId: 'svc-b', _id: 'svc-b', name: 'Gel' };
    delete gel.nodeId;
    const { service, doc } = harness({ services: [unlinked(), { ...gel }], pricing: {} });
    const calls: any[] = [];
    const real = (service as any).sowModel.findOneAndUpdate;
    (service as any).sowModel.findOneAndUpdate = (filter: any, u: any): any => {
      calls.push({ filter, u });
      return real(filter, u);
    };
    const whole = jest.fn();
    (service as any).sowModel.findByIdAndUpdate = whole;
    expect(await service.linkServiceNodeIds('sow-1', [{ serviceId: 'svc-a', nodeId: 'node-1' }])).toBe(true);
    expect(whole).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0].u).toEqual({ $set: { 'services.0.nodeId': 'node-1' } });
    expect(calls[0].filter).toMatchObject({ _id: 'sow-1', 'services.0.serviceId': 'svc-a', 'services.0.nodeId': null });
    expect(doc.services[0]).toEqual({ ...unlinked(), nodeId: 'node-1' });
    expect(doc.services[1]).toEqual(gel);
  });

  it('leaves a SOW as the other writer left it when a line changed between the read and the write (F7)', async () => {
    const { service, doc } = harness({ services: [unlinked()], pricing: { baseCost: 200 } });
    // A job sync lands after the read: it rewrites the lines, already carrying ids.
    const synced = [{ ...pcr(9), cost: 450 }];
    const read = (service as any).sowModel.findById;
    (service as any).sowModel.findById = (id: string): any => {
      const result = read(id);
      return {
        exec: async (): Promise<any> => {
          const seen = JSON.parse(JSON.stringify(await result.exec()));
          doc.services = synced;
          return seen;
        }
      };
    };
    expect(await service.linkServiceNodeIds('sow-1', [{ serviceId: 'svc-a', nodeId: 'node-1' }])).toBe(false);
    expect(doc.services).toBe(synced);
    expect(doc.services[0].cost).toBe(450);
  });

  it('leaves a line alone when the sync reordered the lines, so index 0 now holds another service (F7)', async () => {
    const gel = { ...pcr(1), serviceId: 'svc-b', _id: 'svc-b', name: 'Gel' };
    delete gel.nodeId;
    const { service, doc } = harness({ services: [unlinked(), { ...gel }], pricing: {} });
    const read = (service as any).sowModel.findById;
    (service as any).sowModel.findById = (id: string): any => ({
      exec: async (): Promise<any> => {
        const seen = JSON.parse(JSON.stringify(await read(id).exec()));
        doc.services = [{ ...gel }, unlinked()];
        return seen;
      }
    });
    expect(await service.linkServiceNodeIds('sow-1', [{ serviceId: 'svc-a', nodeId: 'node-1' }])).toBe(false);
    expect(doc.services.map((l: any) => l.nodeId)).toEqual([undefined, undefined]);
  });
});

describe('SOWService.update with id-less wire services (F23)', () => {
  const bare = (multiplier: number): any => {
    const line = pcr(multiplier);
    delete line.nodeId;
    return line;
  };
  const gel = (): any => {
    const line = { ...bare(1), serviceId: 'svc-b', _id: 'svc-b', name: 'Gel', unitCost: 10, cost: 10 };
    return line;
  };
  const twoSteps = [
    { id: 'svc-a', nodeId: 'node-1' },
    { id: 'svc-a', nodeId: 'node-2' }
  ];
  const wire = { services: [{ id: 'svc-a', name: 'PCR', description: '', category: 'molecular-biology', cost: 400 }] } as any;
  const secondOverridden = { ...pcr(4), nodeId: 'node-2', unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 };
  const secondList = [{ nodeId: 'node-2', unitCost: 40 }];

  it('keeps the edited price on the second of two lines for one service, and gives both their step ids', async () => {
    const { service, doc } = harness({ services: [{ ...pcr(4), nodeId: 'node-1' }, secondOverridden], pricing: { baseCost: 360, adjustments: [], totalCost: 360, lineOverrides: secondList } }, [
      bare(4),
      bare(4)
    ]);
    (service as any).collectSowServiceInputs = async (): Promise<any[]> => twoSteps;
    await service.update('sow-1', wire);
    expect(doc.services.map((l: any) => l.nodeId)).toEqual(['node-1', 'node-2']);
    expect(doc.services[0]).toMatchObject({ unitCost: 50, cost: 200 });
    expect(doc.services[0].catalogUnitCost).toBeUndefined();
    expect(doc.services[1]).toMatchObject({ unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 });
    expect(doc.pricing.lineOverrides).toEqual(secondList);
    expect(doc.pricing).toMatchObject({ baseCost: 360, totalCost: 360 });
  });

  it('links only the services it is certain of when the sequence does not match the steps, without an error', async () => {
    const { service, doc } = harness({ services: [], pricing: { baseCost: 0, adjustments: [], totalCost: 0 } }, [bare(4), gel(), bare(4)]);
    (service as any).collectSowServiceInputs = async (): Promise<any[]> => twoSteps.concat([{ id: 'svc-b', nodeId: 'node-3' }]);
    await service.update('sow-1', wire);
    expect(doc.services.map((l: any) => l.nodeId)).toEqual([undefined, 'node-3', undefined]);
  });

  it('leaves the lines id-less, without an error, when the job cannot be read', async () => {
    const { service, doc } = harness({ services: [], pricing: { adjustments: [] } }, [bare(4)]);
    (service as any).getJobForSow = async (): Promise<any> => null;
    await service.update('sow-1', wire);
    expect(doc.services[0].nodeId).toBeUndefined();
  });

  it('never reads the job steps when every rebuilt line already carries an id (the sync path)', async () => {
    const { service } = harness({ services: [overridden], pricing: { baseCost: 160, adjustments: [], totalCost: 160, lineOverrides: list } }, [pcr(4)]);
    const spy = jest.spyOn(service, 'jobStepIds');
    await service.update('sow-1', syncInput);
    expect(spy).not.toHaveBeenCalled();
  });
});
