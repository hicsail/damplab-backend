import { BugClosedPoller } from './bug-closed-poller.service';
import { readNotionBugSettings } from './notion-bug-settings';

const settings = readNotionBugSettings({ apiToken: 't', dataSourceId: 'ds-1', canvasEnv: 'Staging', closedPollMinutes: 5 });
const rt = (s: string): any[] => [{ plain_text: s }];
const closed = (id: string, src: string, subs: string[] = []): any => ({
  id,
  last_edited_time: '2026-11-12T00:00:00Z',
  parent: { data_source_id: 'ds-1' },
  properties: {
    Name: { type: 'title', title: rt(`Row ${id}`) },
    Status: { type: 'status', status: { name: 'Completed' } },
    'Canvas Env': { type: 'select', select: { name: 'Staging' } },
    'Source Bug ID': { type: 'rich_text', rich_text: rt(src) },
    'Sub-items': { type: 'relation', relation: subs.map((s) => ({ id: s })) }
  }
});
const rep = (id: string, extra: any = {}): any => ({
  _id: id,
  name: `Report ${id}`,
  reporterSub: `sub-${id}`,
  reporterEmail: `${id}@bu.edu`,
  closedNotifiedAt: null,
  reporterRole: 'Client',
  ...extra
});

function harness(pages: any[], reportsById: Record<string, any>, byPage: Record<string, any> = {}, subPages: Record<string, any> = {}, claimOverride?: any): any {
  const client: any = { queryAll: jest.fn(async () => pages), getPage: jest.fn(async (id: string) => subPages[id]) };
  const reports: any = {
    findByIds: jest.fn(async (ids: string[]) => ids.map((i) => reportsById[i]).filter(Boolean)),
    findByNotionPageIds: jest.fn(async (ids: string[]) => ids.map((i) => byPage[i]).filter(Boolean)),
    releaseClosedNotification: jest.fn(async () => undefined),
    claimClosedNotification: claimOverride ?? jest.fn(async (id: string) => (reportsById[id].closedNotifiedAt ? null : { ...reportsById[id], closedNotifiedAt: new Date() }))
  };
  const notifier: any = { notify: jest.fn(async () => undefined) };
  return { poller: new BugClosedPoller(client, settings, reports, notifier), client, reports, notifier };
}

describe('BugClosedPoller (R7, R10)', () => {
  it('asks Notion only for Completed rows (so Canceled and Duplicate are never queried) in its own env, with no parent, edited in the last 24 h', async () => {
    const { poller, client } = harness([], {});
    await poller.tick(new Date('2026-11-12T12:00:00Z'));
    expect(client.queryAll).toHaveBeenCalledWith('ds-1', {
      filter: {
        and: [
          { property: 'Status', status: { equals: 'Completed' } },
          { property: 'Canvas Env', select: { equals: 'Staging' } },
          { property: 'Parent item', relation: { is_empty: true } },
          { timestamp: 'last_edited_time', last_edited_time: { on_or_after: '2026-11-11T12:00:00.000Z' } }
        ]
      }
    });
  });

  it("notifies the row's reporter and the reporters of its merged duplicates, once each", async () => {
    const reportsById = { r1: rep('r1'), r2: rep('r2', { notionPageId: 'suba' }), r3: rep('r3') };
    // Page ids are stored and looked up normalized (dashes stripped, lower case).
    const { poller, notifier, reports } = harness(
      [closed('p1', 'r1', ['sub-a', 'sub-b'])],
      reportsById,
      { suba: reportsById.r2 },
      {
        'sub-b': {
          id: 'sub-b',
          last_edited_time: '2026-11-12T00:00:00Z',
          properties: { 'Canvas Env': { type: 'select', select: { name: 'Staging' } }, 'Source Bug ID': { type: 'rich_text', rich_text: rt('r3') } }
        }
      }
    );
    await expect(poller.tick(new Date('2026-11-12T12:00:00Z'))).resolves.toBe(3);
    expect(reports.findByNotionPageIds).toHaveBeenCalledWith(['suba', 'subb']);
    expect(notifier.notify.mock.calls.map((c: any[]) => [c[0]._id, c[1].id])).toEqual([
      ['r1', 'p1'],
      ['r2', 'p1'],
      ['r3', 'p1']
    ]);
  });

  it('skips staff reporters and already-notified reports without claiming them', async () => {
    const reportsById = { r1: rep('r1', { reporterRole: 'Technician' }), r2: rep('r2', { closedNotifiedAt: new Date() }) };
    const { poller, notifier, reports } = harness([closed('p1', 'r1'), closed('p2', 'r2')], reportsById);
    await expect(poller.tick()).resolves.toBe(0);
    expect(notifier.notify).not.toHaveBeenCalled();
    expect(reports.claimClosedNotification).not.toHaveBeenCalled();
  });

  it('sends nothing when the claim is lost to another instance', async () => {
    const reportsById = { r1: rep('r1') };
    const claim = jest.fn(async () => null);
    const { poller, notifier } = harness([closed('p1', 'r1')], reportsById, {}, {}, claim);
    await expect(poller.tick()).resolves.toBe(0);
    expect(claim).toHaveBeenCalledWith('r1');
    expect(notifier.notify).not.toHaveBeenCalled();
  });

  it('releases the claim when notify throws and still notifies the others', async () => {
    const reportsById = { r1: rep('r1'), r2: rep('r2', { notionPageId: 'suba' }) };
    const { poller, notifier, reports } = harness([closed('p1', 'r1', ['sub-a'])], reportsById, { suba: reportsById.r2 });
    notifier.notify.mockRejectedValueOnce(new Error('mongo down'));
    await expect(poller.tick()).resolves.toBe(1);
    expect(reports.releaseClosedNotification).toHaveBeenCalledTimes(1);
    expect(reports.releaseClosedNotification).toHaveBeenCalledWith('r1');
    expect(notifier.notify.mock.calls.map((c: any[]) => c[0]._id)).toEqual(['r1', 'r2']);
  });

  it('does not start without Notion configured (R13)', () => {
    jest.useFakeTimers({ doNotFake: ['performance'] });
    const off = new BugClosedPoller({} as any, readNotionBugSettings({}), {} as any, {} as any);
    off.start();
    expect(jest.getTimerCount()).toBe(0);
    const on = harness([], {}).poller;
    on.onModuleInit(); // a no-op under jest, so the suite never polls
    expect(jest.getTimerCount()).toBe(0);
    on.start();
    expect(jest.getTimerCount()).toBe(1);
    on.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });
});
