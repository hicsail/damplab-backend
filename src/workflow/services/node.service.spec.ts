import { WorkflowNodeService } from './node.service';
import { WorkflowNodeState } from '../models/node.model';

/**
 * `getByIDs` is what `Workflow.nodes` resolves through, so its ordering is the
 * ordering every operation list in the UI ends up rendering. Mongo's `$in` gives
 * back natural (creation) order, which only coincides with the workflow's stored
 * flow order until an edit inserts a node mid-chain.
 */
describe('WorkflowNodeService.getByIDs', () => {
  const NODE_A = '00000000000000000000000a';
  const NODE_B = '00000000000000000000000b';
  const NODE_C = '00000000000000000000000c';

  /** Stands in for Mongo: answers `$in` in creation order, never the argument's. */
  const serviceReturning = (creationOrder: string[]): WorkflowNodeService => {
    const nodeModel = {
      find: jest.fn(async ({ _id }: { _id: { $in: string[] } }) => {
        const wanted = new Set(_id.$in.map(String));
        return creationOrder.filter((id) => wanted.has(id)).map((id) => ({ _id: id }));
      })
    };

    return new WorkflowNodeService(nodeModel as any, {} as any, {} as any, {} as any, {} as any);
  };

  it('returns nodes in the order they were asked for, not the order Mongo stored them', async () => {
    const service = serviceReturning([NODE_A, NODE_B, NODE_C]);

    const result = await service.getByIDs([NODE_C, NODE_A, NODE_B]);

    expect(result.map((node) => String(node._id))).toEqual([NODE_C, NODE_A, NODE_B]);
  });

  it('places a newly created node where the workflow puts it, not last', async () => {
    // The reported bug: B is inserted between A and C by an edit, so it is the
    // newest document, but the workflow lists it second.
    const service = serviceReturning([NODE_A, NODE_C, NODE_B]);

    const result = await service.getByIDs([NODE_A, NODE_B, NODE_C]);

    expect(result.map((node) => String(node._id))).toEqual([NODE_A, NODE_B, NODE_C]);
  });

  it('drops ids with no matching document rather than leaving a hole', async () => {
    const service = serviceReturning([NODE_A, NODE_C]);

    const result = await service.getByIDs([NODE_A, NODE_B, NODE_C]);

    expect(result.map((node) => String(node._id))).toEqual([NODE_A, NODE_C]);
  });

  it('returns nothing for an empty id list', async () => {
    const service = serviceReturning([NODE_A, NODE_B]);

    expect(await service.getByIDs([])).toEqual([]);
  });
});

/**
 * The bench's equipment chips. One item at a time, atomically, and only while
 * the operation is in progress — a queued node's hold blocks nobody, so it must
 * not be recorded as a reservation.
 */
describe('WorkflowNodeService.setEquipmentReserved', () => {
  const NODE = '00000000000000000000000a';
  const ITEM = '0000000000000000000000f1';
  const conflict = { itemId: ITEM, source: 'BOOKING', label: 'booked by Jane' };

  const setup = (opts: { conflictsBefore?: any[]; conflictsAfter?: any[]; stillInProgress?: boolean } = {}): { service: WorkflowNodeService; nodeModel: any; findItemConflicts: jest.Mock } => {
    const exec = (v: any): { exec: jest.Mock } => ({ exec: jest.fn(async () => v) });
    const nodeModel = {
      findOneAndUpdate: jest.fn((filter: any, update: any) => exec(opts.stillInProgress === false && update.$addToSet ? null : { _id: NODE, usedInventory: [ITEM] })),
      updateOne: jest.fn(() => exec({}))
    };
    const findItemConflicts = jest
      .fn()
      .mockResolvedValueOnce(opts.conflictsBefore ?? [])
      .mockResolvedValueOnce(opts.conflictsAfter ?? []);
    const service = new WorkflowNodeService(nodeModel as any, {} as any, {} as any, {} as any, { findItemConflicts } as any);
    return { service, nodeModel, findItemConflicts };
  };
  const node = (state: WorkflowNodeState, extra: any = {}): any => ({ _id: NODE, state, ...extra });

  it('adds the one item to the hold, checking the pool without counting the node itself', async () => {
    const { service, nodeModel, findItemConflicts } = setup();
    await service.setEquipmentReserved(node(WorkflowNodeState.IN_PROGRESS), ITEM, true);
    expect(findItemConflicts).toHaveBeenCalledWith(expect.objectContaining({ itemIds: [ITEM], excludeNodeId: NODE }));
    const [filter, update] = nodeModel.findOneAndUpdate.mock.calls[0] as any[];
    expect(filter).toEqual({ _id: NODE, state: WorkflowNodeState.IN_PROGRESS });
    expect(String(update.$addToSet.usedInventory)).toBe(ITEM);
  });

  it('uses the operation’s own reservation window when it has one', async () => {
    const start = new Date('2026-12-09T14:00:00Z');
    const end = new Date('2026-12-09T16:00:00Z');
    const { service, findItemConflicts } = setup();
    await service.setEquipmentReserved(node(WorkflowNodeState.IN_PROGRESS, { inventoryReservationStart: start, inventoryReservationEnd: end }), ITEM, true);
    expect(findItemConflicts).toHaveBeenCalledWith(expect.objectContaining({ start, end }));
  });

  it('refuses a queued operation and writes nothing', async () => {
    const { service, nodeModel } = setup();
    await expect(service.setEquipmentReserved(node(WorkflowNodeState.QUEUED), ITEM, true)).rejects.toThrow('Start the operation');
    expect(nodeModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('refuses equipment another operation or booking holds, naming it', async () => {
    const { service, nodeModel } = setup({ conflictsBefore: [conflict] });
    await expect(service.setEquipmentReserved(node(WorkflowNodeState.IN_PROGRESS), ITEM, true)).rejects.toThrow('booked by Jane');
    expect(nodeModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('backs out when someone else reserved it between the check and the write', async () => {
    const { service, nodeModel } = setup({ conflictsAfter: [conflict] });
    await expect(service.setEquipmentReserved(node(WorkflowNodeState.IN_PROGRESS), ITEM, true)).rejects.toThrow('just reserved elsewhere');
    const [filter, update] = nodeModel.updateOne.mock.calls[0] as any[];
    expect(filter).toEqual({ _id: NODE });
    expect(String(update.$pull.usedInventory)).toBe(ITEM);
  });

  it('refuses when the operation left IN_PROGRESS before the write landed', async () => {
    const { service } = setup({ stillInProgress: false });
    await expect(service.setEquipmentReserved(node(WorkflowNodeState.IN_PROGRESS), ITEM, true)).rejects.toThrow('no longer in progress');
  });

  it('releases with a $pull, in any state, without consulting the pool', async () => {
    const { service, nodeModel, findItemConflicts } = setup();
    await service.setEquipmentReserved(node(WorkflowNodeState.COMPLETE), ITEM, false);
    const [, update] = nodeModel.findOneAndUpdate.mock.calls[0] as any[];
    expect(String(update.$pull.usedInventory)).toBe(ITEM);
    expect(findItemConflicts).not.toHaveBeenCalled();
  });

  it('rejects an id that is not an ObjectId', async () => {
    const { service } = setup();
    await expect(service.setEquipmentReserved(node(WorkflowNodeState.IN_PROGRESS), 'not-an-id', true)).rejects.toThrow('not a valid equipment id');
  });
});
