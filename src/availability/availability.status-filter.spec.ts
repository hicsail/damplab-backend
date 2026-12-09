import mongoose from 'mongoose';
import { AvailabilityService } from './availability.service';

// A chainable stand-in for `model.find(filter).select().lean().exec()` that
// records the filter it was queried with.
const fakeModel = (rows: any[] = []): { calls: any[]; find: (filter: any) => any } => {
  const calls: any[] = [];
  const chain: any = { select: (): any => chain, lean: (): any => chain, exec: async (): Promise<any[]> => rows };
  return {
    calls,
    find: (filter: any): any => {
      calls.push(filter);
      return chain;
    }
  };
};

describe('AvailabilityService.findItemConflicts — which bookings hold a slot', () => {
  const itemId = '6a9071a476a66b88f3059da1';
  const start = new Date('2026-09-27T13:00:00Z');
  const end = new Date('2026-09-27T14:00:00Z');

  it('counts a usage-confirmed (COMPLETED) booking as still holding its slot', async () => {
    // Confirming usage flips a booking to COMPLETED, and staff may confirm a
    // booking before it runs. It must keep blocking the slot and keep showing
    // as busy on every other calendar, or the item gets double-booked.
    const bookings = fakeModel();
    const service = new AvailabilityService(fakeModel() as any, bookings as any);
    await service.findItemConflicts({ itemIds: [itemId], start, end });
    expect(bookings.calls[0].status.$in).toEqual(expect.arrayContaining(['TENTATIVE', 'RESERVED', 'IN_USE', 'COMPLETED']));
  });

  it('never counts a cancelled booking', async () => {
    const bookings = fakeModel();
    const service = new AvailabilityService(fakeModel() as any, bookings as any);
    await service.findItemConflicts({ itemIds: [itemId], start, end });
    expect(bookings.calls[0].status.$in).not.toContain('CANCELLED');
  });
});

/**
 * An operation's own hold. The bench reserves equipment on an in-progress
 * operation with no planned window; that hold must block others for as long as
 * the work is visibly still running, not just until start + estimate.
 */
describe('AvailabilityService.findItemConflicts — operation holds', () => {
  const itemId = '6a9071a476a66b88f3059da1';
  const HOUR = 3_600_000;
  const IN_PROGRESS = 1;
  const QUEUED = 0;
  const holding = (node: any): AvailabilityService => {
    const nodes = fakeModel([{ _id: 'n1', label: 'PCR', usedInventory: [new mongoose.Types.ObjectId(itemId)], ...node }]);
    return new AvailabilityService(nodes as any, fakeModel() as any);
  };

  it('blocks now when a running operation has overrun its default window', async () => {
    const service = holding({ state: IN_PROGRESS, startedAt: new Date(Date.now() - 30 * 24 * HOUR) });
    const conflicts = await service.findItemConflicts({ itemIds: [itemId] });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].label).toContain('PCR');
  });

  it('still blocks a slot starting shortly after now', async () => {
    const service = holding({ state: IN_PROGRESS, startedAt: new Date(Date.now() - 10 * HOUR), estimatedMinutes: 30 });
    const start = new Date(Date.now() + 0.5 * HOUR);
    expect(await service.findItemConflicts({ itemIds: [itemId], start, end: new Date(start.getTime() + HOUR) })).toHaveLength(1);
  });

  it('does not block a slot tomorrow: the running hold is not open-ended', async () => {
    const service = holding({ state: IN_PROGRESS, startedAt: new Date(Date.now() - 10 * HOUR) });
    const start = new Date(Date.now() + 24 * HOUR);
    expect(await service.findItemConflicts({ itemIds: [itemId], start, end: new Date(start.getTime() + HOUR) })).toHaveLength(0);
  });

  it('keeps an explicit reservation end as planned, even while running', async () => {
    const end = new Date(Date.now() - HOUR);
    const service = holding({ state: IN_PROGRESS, inventoryReservationStart: new Date(Date.now() - 3 * HOUR), inventoryReservationEnd: end });
    expect(await service.findItemConflicts({ itemIds: [itemId] })).toHaveLength(0);
  });

  it('ignores a queued operation with no planned window', async () => {
    const service = holding({ state: QUEUED, startedAt: new Date() });
    expect(await service.findItemConflicts({ itemIds: [itemId] })).toHaveLength(0);
  });
});
