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
      'Research Group': { type: 'multi_select', multi_select: [{ name: 'DAMP' }] }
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
