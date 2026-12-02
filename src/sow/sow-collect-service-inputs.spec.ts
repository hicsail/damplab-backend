import { SOWService } from './sow.service';

/**
 * What the workflow sync hands the SOW, and what it deliberately does not.
 *
 * `node.price` is a line total — `calculateServiceCost` returns unit price times
 * multiplier. This used to be written into `unitCost` as well as `cost`, and
 * `transformServices` passes `unitCost` on as a *unit* fallback, so a catalog
 * service with no resolvable price of its own was multiplied a second time:
 * `unit x N x N`. The seam is only safe while this emits the total once, under
 * the name that says it is a total.
 */
function harness(nodes: unknown[]): SOWService {
  const workflowService: any = { findById: async () => ({ nodes: nodes.map((n: any) => String(n._id)) }) };
  const workflowNodeService: any = { getByIDs: async () => nodes };
  return new SOWService({} as any, {} as any, {} as any, {} as any, workflowService, workflowNodeService);
}

const job: any = { workflows: ['wf1'] };

describe('collectSowServiceInputs', () => {
  it('emits the node price as a line total and nothing as a unit price', async () => {
    const service = harness([{ _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 200, formData: [] }]);

    const [line] = await service.collectSowServiceInputs(job);

    expect(line.cost).toBe(200);
    expect(line.unitCost).toBeUndefined();
  });

  it('keeps the node order the workflow declares', async () => {
    const service = harness([
      { _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 10, formData: [] },
      { _id: 'n1', service: { _id: 'svc-b' }, label: 'Gel', price: 20, formData: [] }
    ]);

    const lines = await service.collectSowServiceInputs(job);

    expect(lines.map((l: any) => l.id)).toEqual(['svc-a', 'svc-b']);
  });

  it('carries the node formData through, which is what the line is repriced from', async () => {
    const formData = [{ id: '__runCount', value: 4 }];
    const service = harness([{ _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 200, formData }]);

    const [line] = await service.collectSowServiceInputs(job);

    expect(line.formData).toEqual(formData);
  });

  it('reuses the stored name, description and category, but never a stored price', async () => {
    const service = harness([{ _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 200, formData: [] }]);
    const existing = [{ name: 'Named by staff', description: 'Described by staff', category: 'sequencing', cost: 999, unitCost: 999 }];

    const [line] = await service.collectSowServiceInputs(job, existing);

    expect(line).toMatchObject({ name: 'Named by staff', description: 'Described by staff', category: 'sequencing', cost: 200 });
    expect(line.unitCost).toBeUndefined();
  });

  it('treats a node with no price as zero rather than undefined', async () => {
    const service = harness([{ _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', formData: [] }]);

    const [line] = await service.collectSowServiceInputs(job);

    expect(line.cost).toBe(0);
  });

  it('stamps each line with the node it prices', async () => {
    const service = harness([{ _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 200, formData: [] }]);
    const [line] = await service.collectSowServiceInputs(job);
    expect(line.nodeId).toBe('n0');
  });

  it('carries names over by node, so deleting a step moves nothing onto the wrong line (18, F1)', async () => {
    const service = harness([
      { _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 10, formData: [] },
      { _id: 'n2', service: { _id: 'svc-c' }, label: 'Seq', price: 30, formData: [] }
    ]);
    const existing = [
      { nodeId: 'n0', name: 'A', description: 'a', category: 'cat-a' },
      { nodeId: 'n1', name: 'B', description: 'b', category: 'cat-b' },
      { nodeId: 'n2', name: 'C', description: 'c', category: 'cat-c' }
    ];
    const lines = await service.collectSowServiceInputs(job, existing);
    expect(lines.map((l: any) => [l.nodeId, l.name, l.description, l.category])).toEqual([
      ['n0', 'A', 'a', 'cat-a'],
      ['n2', 'C', 'c', 'cat-c']
    ]);
  });

  it('takes a new step’s name from its node, not from whatever stored line held its position', async () => {
    const service = harness([
      { _id: 'n9', service: { _id: 'svc-z' }, label: 'New step', price: 5, formData: [] },
      { _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 10, formData: [] }
    ]);
    const lines = await service.collectSowServiceInputs(job, [{ nodeId: 'n0', name: 'Named PCR', description: 'd', category: 'c' }]);
    expect(lines[0]).toMatchObject({ nodeId: 'n9', name: 'New step', category: 'molecular-biology' });
    expect(lines[1]).toMatchObject({ nodeId: 'n0', name: 'Named PCR' });
  });

  // A1: a save links only the steps it can be certain of, so a core can be partly linked.
  const partlyLinked = [
    { serviceId: 'svc-a', nodeId: 'n0', name: 'A', description: 'a', category: 'cat-a' },
    { serviceId: 'svc-b', name: 'B1', description: 'b1', category: 'cat-b1' },
    { serviceId: 'svc-b', name: 'B2', description: 'b2', category: 'cat-b2' }
  ];

  it('in a partly linked core, pairs each id-less line with the next step of its own service (A1)', async () => {
    const service = harness([
      { _id: 'n0', service: { _id: 'svc-a' }, label: 'PCR', price: 10, formData: [] },
      { _id: 'n1', service: { _id: 'svc-b' }, label: 'Seq', price: 20, formData: [] },
      { _id: 'n2', service: { _id: 'svc-b' }, label: 'Seq', price: 30, formData: [] }
    ]);
    const lines = await service.collectSowServiceInputs(job, partlyLinked);
    expect(lines.map((l: any) => [l.nodeId, l.name, l.description, l.category])).toEqual([
      ['n0', 'A', 'a', 'cat-a'],
      ['n1', 'B1', 'b1', 'cat-b1'],
      ['n2', 'B2', 'b2', 'cat-b2']
    ]);
  });

  it('never moves a linked line onto another step, even after its own step was deleted (A1)', async () => {
    const service = harness([
      { _id: 'n1', service: { _id: 'svc-b' }, label: 'Seq', price: 20, formData: [] },
      { _id: 'n2', service: { _id: 'svc-b' }, label: 'Seq', price: 30, formData: [] }
    ]);
    const lines = await service.collectSowServiceInputs(job, partlyLinked);
    expect(lines.map((l: any) => [l.nodeId, l.name, l.category])).toEqual([
      ['n1', 'B1', 'cat-b1'],
      ['n2', 'B2', 'cat-b2']
    ]);
  });
});
