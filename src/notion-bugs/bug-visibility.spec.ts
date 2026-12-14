/* eslint-disable @typescript-eslint/explicit-function-return-type -- test doubles */
import { pageToRow } from './notion-bug.mapper';
import { CanvasEnv } from './notion-bugs.enums';
import { commentAccess, commentKeyPrefix, isBugStaff, reportBelongsTo, reporterTierLabel, scopeRows, tierLabelHoldsBacklogView, toBugItem } from './bug-visibility';

const row = (id: string, env: string | null, sourceBugId: string | null, parentId: string | null = null) =>
  pageToRow({
    id,
    last_edited_time: '2026-11-10T00:00:00Z',
    parent: { data_source_id: 'ds' },
    properties: {
      'Canvas Env': { type: 'select', select: env ? { name: env } : null },
      'Source Bug ID': { type: 'rich_text', rich_text: sourceBugId ? [{ plain_text: sourceBugId }] : [] },
      'Parent item': { type: 'relation', relation: parentId ? [{ id: parentId }] : [] }
    }
  });

const rows = [
  row('mine-1', 'Staging', 'r1', 'parent-1'),
  row('parent-1', 'Staging', 'other'),
  row('prod-same-id', 'Prod', 'r1'), // same Mongo id, other env: not mine
  row('migrated', null, 'r1'),
  row('theirs', 'Staging', 'r9')
];
const client = { staff: false, env: CanvasEnv.STAGING, myReportIds: new Set(['r1']) };
const staff = { staff: true, env: CanvasEnv.STAGING, myReportIds: new Set<string>() };

describe('row scoping (R4)', () => {
  it('shows a non-staff caller their own rows in their env, plus the parent their row was merged into', () => {
    expect(scopeRows(rows, client).map((s) => [s.row.id, s.isMine, s.viaParent])).toEqual([
      ['mine-1', true, false],
      ['parent-1', false, true]
    ]);
  });
  it('shows staff everything', () => {
    expect(scopeRows(rows, staff)).toHaveLength(5);
  });
});

describe('toBugItem hides other people from non-staff (F11)', () => {
  const full = pageToRow({
    id: 'parent-1',
    last_edited_time: '2026-11-10T00:00:00Z',
    parent: { data_source_id: 'ds' },
    properties: {
      Reporter: { type: 'rich_text', rich_text: [{ plain_text: 'Dana Other' }] },
      'Reporter Role': { type: 'select', select: { name: 'Technician' } },
      'Research Groups': { type: 'multi_select', multi_select: [{ name: 'DAMP' }] }
    }
  });
  it('nulls reporter name, role and research groups on a viaParent row for a client', () => {
    const item = toBugItem(full, client, { isMine: false, viaParent: true }, null);
    expect(item).toMatchObject({ reporterName: null, reporterRole: null, researchGroups: [] });
  });
  it("keeps them on the caller's own row", () => {
    expect(toBugItem(full, client, { isMine: true, viaParent: false }, null)).toMatchObject({ reporterName: 'Dana Other', reporterRole: 'Technician', researchGroups: ['DAMP'] });
  });
  it('leaves staff unchanged', () => {
    expect(toBugItem(full, staff, { isMine: false, viaParent: false }, null)).toMatchObject({ reporterName: 'Dana Other', reporterRole: 'Technician', researchGroups: ['DAMP'] });
  });
});

describe('a merged parent is a summary for its children reporters (A7)', () => {
  const parent = pageToRow({
    id: 'parent-1',
    url: 'https://notion.so/parent-1',
    last_edited_time: '2026-11-10T00:00:00Z',
    parent: { data_source_id: 'ds' },
    properties: {
      Name: { type: 'title', title: [{ plain_text: 'Parent bug' }] },
      Type: { type: 'select', select: { name: 'Bug' } },
      Status: { type: 'status', status: { name: 'In progress' } },
      Occurrences: { type: 'number', number: 3 },
      Importance: { type: 'select', select: { name: 'Major' } },
      Areas: { type: 'select', select: { name: 'Jobs' } },
      Owner: { type: 'people', people: [{ id: 'u1', name: 'Dana' }] },
      Reporter: { type: 'rich_text', rich_text: [{ plain_text: 'Dana Other' }] },
      Epic: { type: 'rich_text', rich_text: [{ plain_text: 'An epic' }] },
      'Canvas Link/URL': { type: 'url', url: 'https://canvas/x' },
      'Source Bug ID': { type: 'rich_text', rich_text: [{ plain_text: 'other' }] },
      'Canvas Env': { type: 'select', select: { name: 'Staging' } },
      'Parent item': { type: 'relation', relation: [{ id: 'gp' }] },
      'Sub-items': { type: 'relation', relation: [{ id: 'kid' }] }
    }
  });
  it('returns only name, type, status and occurrences, and flags mergedParent', () => {
    // the fixture really holds what must be withheld
    expect(parent).toMatchObject({ importance: 'MAJOR', areas: ['Jobs'], epic: 'An epic', canvasUrl: 'https://canvas/x', parentId: 'gp', subItemIds: ['kid'] });
    expect(parent.owners).toHaveLength(1);
    const item = toBugItem(parent, client, { isMine: false, viaParent: true }, 'leaky summary');
    expect(item).toMatchObject({
      id: 'parent-1',
      name: 'Parent bug',
      type: parent.type,
      status: parent.status,
      occurrences: parent.occurrences,
      mergedParent: true,
      isMine: false,
      canComment: false,
      commentBlockedReason: 'Comment on your own report, which was merged into this one',
      summary: null,
      parentId: null,
      importance: null,
      areas: [],
      subAreas: [],
      owners: [],
      researchGroups: [],
      subItemIds: [],
      reporterName: null,
      reporterRole: null,
      epic: null,
      userStory: null,
      canvasEnv: null,
      canvasVersion: null,
      canvasUrl: null,
      sourceBugId: null,
      reportedOn: null,
      closedOn: null,
      hasWorkaround: null,
      notionUrl: null,
      clickupUrl: null
    });
  });
  it('is false for the callers own row and for staff, which stay in full', () => {
    expect(toBugItem(parent, client, { isMine: true, viaParent: false }, 's').mergedParent).toBe(false);
    const asStaff = toBugItem(parent, staff, { isMine: false, viaParent: true }, 's');
    expect(asStaff).toMatchObject({ mergedParent: false, summary: 's', epic: 'An epic', canvasUrl: 'https://canvas/x' });
    expect(toBugItem(parent, staff, { isMine: false, viaParent: false }, null).mergedParent).toBe(false);
  });
});

describe('comment access (R6, D5)', () => {
  it('lets anyone comment on a visible row in their own env', () => {
    expect(commentAccess(rows[0], client, { isMine: true, viaParent: false })).toEqual({ canComment: true, reason: null });
  });
  it('sends you to the other env, or to Notion for a row with no env', () => {
    expect(commentAccess(rows[2], staff, { isMine: false, viaParent: false })).toEqual({ canComment: false, reason: 'Comment on this from Prod' });
    expect(commentAccess(rows[3], staff, { isMine: false, viaParent: false })).toEqual({ canComment: false, reason: 'Comment on this in Notion' });
  });
  it('keeps a merged parent read-only for a non-staff reporter', () => {
    expect(commentAccess(rows[1], client, { isMine: false, viaParent: true })).toEqual({ canComment: false, reason: 'Comment on your own report, which was merged into this one' });
    expect(commentAccess(rows[1], staff, { isMine: false, viaParent: false }).canComment).toBe(true);
  });
});

describe('identity helpers', () => {
  it('knows staff by bugbacklog:view', () => {
    expect(isBugStaff({ realm_access: { roles: ['technician'] } })).toBe(true);
    expect(isBugStaff({ realm_access: { roles: ['client-unassisted-equipment-user'] } })).toBe(false);
  });
  it('labels the reporter with the highest tier held', () => {
    expect(reporterTierLabel({ realm_access: { roles: ['technician', 'damplab-staff'] } })).toBe('Administrator');
    expect(reporterTierLabel({ realm_access: { roles: [] } })).toBe('Client');
  });
  it('knows which stored tiers hold bugbacklog:view (D2)', () => {
    expect(['Administrator', 'Technician', 'Equipment User', 'Client', null].map(tierLabelHoldsBacklogView)).toEqual([true, true, false, false, false]);
  });
  it('matches a report by sub, or by email for older reports with no sub', () => {
    expect(reportBelongsTo({ reporterSub: 's1', reporterEmail: 'a@x' }, { sub: 's1' })).toBe(true);
    expect(reportBelongsTo({ reporterSub: 's1', reporterEmail: 'a@x' }, { sub: 's2', email: 'a@x' })).toBe(false);
    expect(reportBelongsTo({ reporterSub: null, reporterEmail: 'A@X' }, { sub: 's2', email: 'a@x' })).toBe(true);
    expect(reportBelongsTo({}, { sub: 's2', email: 'a@x' })).toBe(false);
  });
  it('builds a comment upload prefix from the normalized page id', () => {
    expect(commentKeyPrefix('AB-cd')).toBe('bugs/comments/abcd/');
  });
});
