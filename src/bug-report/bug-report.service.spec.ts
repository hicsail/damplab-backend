/* eslint-disable @typescript-eslint/explicit-function-return-type -- test doubles */
import { BugReportService } from './bug-report.service';
import { BugSeverity } from './bug-report.model';
import { BugType } from '../notion-bugs/notion-bugs.enums';

/** A model double that records what the service asks Mongo. */
function harness() {
  const calls: any = {};
  const exec = (value: any) => ({ exec: async () => value, lean: () => ({ exec: async () => value }), sort: () => ({ exec: async () => value }) });
  const model: any = function (this: any, doc: any) {
    Object.assign(this, doc);
    this.save = async () => ({ _id: 'new1', ...doc });
    calls.created = doc;
  };
  model.find = jest.fn((q: any) => {
    calls.find = q;
    return exec([{ _id: 'a' }, { _id: 'b', description: 'd' }]);
  });
  model.findOneAndUpdate = jest.fn((q: any, u: any) => {
    calls.claim = { q, u };
    return exec({ _id: 'a' });
  });
  model.updateOne = jest.fn((q: any, u: any) => {
    calls.update = { q, u };
    return exec({});
  });
  return { service: new BugReportService(model), calls, model };
}

describe('BugReportService — Workaround (A9)', () => {
  it('stores the flag and the text for a bug', async () => {
    const { service, calls } = harness();
    await service.createReport(
      {
        type: BugType.BUG,
        name: 'n',
        importance: BugSeverity.MINOR,
        areas: ['Jobs'],
        subAreas: [],
        details: { summary: 's', workaround: 'Reload' },
        hasWorkaround: true,
        canvasUrl: null,
        canvasVersion: null,
        userAgent: null
      },
      { sub: 's1', name: 'Pat', email: 'pat@bu.edu', role: 'Client' }
    );
    expect(calls.created).toMatchObject({ hasWorkaround: true, workaround: 'Reload' });
  });
});

describe('BugReportService — Notion intake fields', () => {
  it('saves the report with the reporter identity, tier and an empty Notion link', async () => {
    const { service, calls } = harness();
    await service.createReport(
      {
        type: BugType.FEATURE,
        name: 'Export',
        importance: BugSeverity.MINOR,
        areas: ['Jobs'],
        subAreas: ['Filter'],
        details: { summary: 'CSV', proposedIdea: 'button' },
        canvasUrl: 'https://c/x',
        canvasVersion: 'dev',
        userAgent: 'UA'
      },
      { sub: 's1', name: 'Pat', email: 'pat@bu.edu', role: 'Client' }
    );
    expect(calls.created).toMatchObject({
      type: 'FEATURE',
      name: 'Export',
      description: 'CSV',
      severity: 'MINOR',
      areas: ['Jobs'],
      subAreas: ['Filter'],
      proposedIdea: 'button',
      canvasUrl: 'https://c/x',
      canvasVersion: 'dev',
      userAgent: 'UA',
      reporterSub: 's1',
      reporterName: 'Pat',
      reporterEmail: 'pat@bu.edu',
      reporterRole: 'Client',
      notionPageId: null,
      closedNotifiedAt: null
    });
  });

  it('finds a reporter by sub, or by email on reports that carry no sub', async () => {
    const { service, calls } = harness();
    await expect(service.findIdsForReporter('s1', 'Pat@BU.edu')).resolves.toEqual(['a', 'b']);
    expect(calls.find.$or[0]).toEqual({ reporterSub: 's1' });
    expect(calls.find.$or[1].reporterSub).toEqual({ $in: [null, ''] });
    expect(calls.find.$or[1].reporterEmail).toEqual({ $regex: '^Pat@BU\\.edu$', $options: 'i' });
  });

  it('claims a closed notification atomically (R10: at most once)', async () => {
    const { service, calls } = harness();
    await service.claimClosedNotification('64a000000000000000000001');
    expect(calls.claim.q).toEqual({ _id: '64a000000000000000000001', closedNotifiedAt: null });
    expect(calls.claim.u.$set.closedNotifiedAt).toBeInstanceOf(Date);
  });

  it('releases a closed-notification claim by unsetting it', async () => {
    const { service, calls } = harness();
    await service.releaseClosedNotification('a');
    expect(calls.update.u).toEqual({ $unset: { closedNotifiedAt: '' } });
  });

  it('claims a Notion insert only while unlinked and unclaimed (or the claim is over 2 minutes old)', async () => {
    const { service, calls } = harness();
    await service.claimNotionInsert('64a000000000000000000001');
    expect(calls.claim.q._id).toBe('64a000000000000000000001');
    expect(calls.claim.q.notionPageId).toBeNull();
    expect(calls.claim.q.$or[0]).toEqual({ notionClaimedAt: null });
    expect(Date.now() - calls.claim.q.$or[1].notionClaimedAt.$lt.getTime()).toBeGreaterThanOrEqual(2 * 60 * 1000 - 50);
    expect(calls.claim.u.$set.notionClaimedAt).toBeInstanceOf(Date);
  });

  it('releases the claim by unsetting it', async () => {
    const { service, calls } = harness();
    await service.releaseNotionClaim('a');
    expect(calls.update.u).toEqual({ $unset: { notionClaimedAt: '' } });
  });

  it('ignores Source Bug IDs that are not Mongo ids', async () => {
    const { service, calls } = harness();
    await service.findByIds(['not-an-id', '64a000000000000000000001']);
    expect(calls.find).toEqual({ _id: { $in: ['64a000000000000000000001'] } });
  });

  it('lists only new-style reports that never reached Notion (D11)', async () => {
    const { service, calls } = harness();
    await service.findPendingNotion();
    expect(calls.find).toEqual({
      name: { $exists: true, $ne: null },
      $or: [{ notionPageId: null }, { notionFilesPending: { $exists: true, $ne: [] } }]
    });
  });

  it('records and clears the attachment keys that did not reach Notion (F46)', async () => {
    const { service, calls } = harness();
    await service.addNotionFilesPending('a', ['k1']);
    expect(calls.update).toEqual({ q: { _id: 'a' }, u: { $addToSet: { notionFilesPending: { $each: ['k1'] } } } });
    await service.clearNotionFilesPending('a', ['k1']);
    expect(calls.update).toEqual({ q: { _id: 'a' }, u: { $pull: { notionFilesPending: { $in: ['k1'] } } } });
  });
});
