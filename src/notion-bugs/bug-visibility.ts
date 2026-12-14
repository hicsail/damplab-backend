import { Permission } from '../auth/permissions/permission.enum';
import { hasPermission, PermissionActor } from '../auth/permissions/permissions';
import { permissionsForRoles } from '../auth/permissions/role-permissions';
import { AccessTier, deriveAccessTier, TIER_LABEL, TIER_ROLE } from '../auth/roles/access-tiers';
import { CanvasEnv } from './notion-bugs.enums';
import { CANVAS_ENV_NAMES, normalizeNotionId } from './notion-bug-schema';
import { NotionBugRow } from './notion-bug.mapper';
import type { BugItem } from './notion-bugs.dto';

export interface BugViewer {
  staff: boolean;
  env: CanvasEnv | null;
  myReportIds: ReadonlySet<string>;
}
export interface RowScope {
  isMine: boolean;
  viaParent: boolean;
}
export const NOT_VISIBLE = 'This item does not exist or you cannot see it.';

/** Staff = `bugbacklog:view` (Administrator, Technician). */
export function isBugStaff(user: PermissionActor | null | undefined): boolean {
  return hasPermission(user, Permission.BugBacklogView);
}

export function reporterTierLabel(user: { realm_access?: { roles?: string[] } } | null | undefined): string {
  return TIER_LABEL[deriveAccessTier(user?.realm_access?.roles ?? [])];
}

/** Whether a stored Reporter Role label grants `bugbacklog:view` (D2). Unknown → false (treated as non-staff). */
export function tierLabelHoldsBacklogView(label?: string | null): boolean {
  const tier = (Object.keys(TIER_LABEL) as AccessTier[]).find((t) => TIER_LABEL[t] === label);
  if (!tier) return false;
  const role = TIER_ROLE[tier];
  return permissionsForRoles(role ? [role] : []).has(Permission.BugBacklogView);
}

export function reportBelongsTo(report: { reporterSub?: string | null; reporterEmail?: string | null }, user: { sub?: string; email?: string } | null | undefined): boolean {
  if (!user) return false;
  if (report.reporterSub) return !!user.sub && report.reporterSub === user.sub;
  return !!report.reporterEmail && !!user.email && report.reporterEmail.toLowerCase() === user.email.toLowerCase();
}

export function isMineRow(row: NotionBugRow, viewer: BugViewer): boolean {
  return !!row.sourceBugId && !!row.canvasEnv && row.canvasEnv === viewer.env && viewer.myReportIds.has(row.sourceBugId);
}

/** R4: staff see every row; anyone else their own rows in their env, plus parents those rows were merged into. */
export function scopeRows(rows: NotionBugRow[], viewer: BugViewer): (RowScope & { row: NotionBugRow })[] {
  const n = normalizeNotionId;
  const mine = new Set(rows.filter((r) => isMineRow(r, viewer)).map((r) => n(r.id)));
  const parents = new Set(rows.filter((r) => mine.has(n(r.id)) && r.parentId).map((r) => n(r.parentId as string)));
  return rows.filter((r) => viewer.staff || mine.has(n(r.id)) || parents.has(n(r.id))).map((r) => ({ row: r, isMine: mine.has(n(r.id)), viaParent: !mine.has(n(r.id)) && parents.has(n(r.id)) }));
}

/** R6 (env) and D5 (merged parents are read-only for non-staff). */
export function commentAccess(row: NotionBugRow, viewer: BugViewer, scope: RowScope): { canComment: boolean; reason: string | null } {
  if (!row.canvasEnv) return { canComment: false, reason: 'Comment on this in Notion' };
  if (row.canvasEnv !== viewer.env) return { canComment: false, reason: `Comment on this from ${CANVAS_ENV_NAMES[row.canvasEnv]}` };
  if (!viewer.staff && !scope.isMine) return { canComment: false, reason: 'Comment on your own report, which was merged into this one' };
  return { canComment: true, reason: null };
}

export function commentKeyPrefix(pageId: string): string {
  return `bugs/comments/${normalizeNotionId(pageId)}/`;
}

export function toBugItem(row: NotionBugRow, viewer: BugViewer, scope: RowScope, summary: string | null): BugItem {
  const access = commentAccess(row, viewer, scope);
  // A7: a parent seen only through the caller's own merged report is a summary: name, type (it picks the drawer
  // layout), status and occurrences. Everything else stays server-side.
  if (!viewer.staff && scope.viaParent && !scope.isMine) {
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      status: row.status,
      importance: null,
      areas: [],
      subAreas: [],
      owners: [],
      reporterName: null,
      reporterRole: null,
      researchGroups: [],
      epic: null,
      userStory: null,
      canvasEnv: null,
      canvasVersion: null,
      canvasUrl: null,
      occurrences: row.occurrences,
      parentId: null,
      subItemIds: [],
      sourceBugId: null,
      reportedOn: null,
      hasWorkaround: null,
      closedOn: null,
      updatedAt: row.updatedAt,
      notionUrl: null,
      clickupUrl: null,
      isMine: false,
      mergedParent: true,
      canComment: false,
      commentBlockedReason: 'Comment on your own report, which was merged into this one',
      summary: null
    };
  }
  // Someone else's name and tier never reach a non-staff caller; that includes the parent a report was merged into.
  const others = !viewer.staff && !scope.isMine;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    importance: row.importance,
    areas: row.areas,
    subAreas: row.subAreas,
    owners: row.owners,
    reporterName: others ? null : row.reporterName,
    reporterRole: others ? null : row.reporterRole,
    researchGroups: others ? [] : row.researchGroups,
    epic: row.epic,
    userStory: row.userStory,
    canvasEnv: row.canvasEnv,
    canvasVersion: row.canvasVersion,
    canvasUrl: row.canvasUrl,
    occurrences: row.occurrences,
    parentId: row.parentId,
    subItemIds: row.subItemIds,
    sourceBugId: row.sourceBugId,
    reportedOn: row.reportedOn,
    hasWorkaround: row.hasWorkaround,
    closedOn: row.closedOn,
    updatedAt: row.updatedAt,
    notionUrl: viewer.staff ? row.url : null,
    clickupUrl: viewer.staff ? row.clickupUrl : null,
    isMine: scope.isMine,
    mergedParent: false,
    canComment: access.canComment,
    commentBlockedReason: access.reason,
    summary
  };
}
