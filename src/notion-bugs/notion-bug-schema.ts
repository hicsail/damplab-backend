import { BugSeverity } from '../bug-report/bug-report.model';
import { BugStatus, BugType, CanvasEnv } from './notion-bugs.enums';

export const NOTION_VERSION = '2026-03-11';
export const NOTION_API_BASE = 'https://api.notion.com/v1';
export const NOTION_SINGLE_PART_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Every Notion column Canvas reads or writes, by its exact name in the 🐞 Bug Triage data source.
 * A renamed column is a one-line change here; `npm run notion:check` names any this file lists and
 * the database lacks.
 */
export const P = {
  name: 'Name',
  type: 'Type',
  status: 'Status',
  importance: 'Importance',
  area: 'Areas',
  subArea: 'Sub-areas',
  owner: 'Owner',
  reporter: 'Reporter',
  reporterEmail: 'Reporter Email',
  reporterRole: 'Reporter Role',
  researchGroup: 'Research Groups',
  epic: 'Epic',
  userStory: 'User Story',
  canvasEnv: 'Canvas Env',
  canvasVer: 'Canvas Ver',
  canvasUrl: 'Canvas Link/URL',
  occurrences: 'Occurrences',
  parent: 'Parent item',
  subItems: 'Sub-items',
  sourceBugId: 'Source Bug ID',
  reportedOn: 'Reported on',
  closedOn: 'Closed on',
  startedOn: 'Started On',
  files: 'Files',
  workaround: 'Workaround',
  clickupLink: 'ClickUp link [Deprecated]'
} as const;

/**
 * Columns the lab's database may not have: Canvas only displays them when present and reads them as
 * null otherwise. A missing one is a note in `notion:check`, not a failure (A10).
 */
export const OPTIONAL_PROPERTIES: readonly string[] = Object.freeze([P.epic, P.userStory, P.clickupLink, P.startedOn]);
/** Everything Canvas writes or depends on; a missing one fails `notion:check`. */
export const REQUIRED_PROPERTIES: readonly string[] = Object.freeze(Object.values(P).filter((n) => !OPTIONAL_PROPERTIES.includes(n)));

/**
 * The Notion property type(s) Canvas reads or writes for each column. A column of another type
 * reads silently as empty, so `npm run notion:check` compares these. Occurrences may be a number
 * or a formula (the mapper handles both).
 */
export const EXPECTED_PROPERTY_TYPES: Record<string, readonly string[]> = Object.freeze({
  [P.name]: ['title'],
  [P.type]: ['select'],
  [P.status]: ['status'],
  [P.importance]: ['select'],
  [P.area]: ['multi_select'],
  [P.subArea]: ['multi_select'],
  [P.owner]: ['people'],
  [P.reporter]: ['rich_text'],
  [P.reporterEmail]: ['email'],
  [P.reporterRole]: ['select'],
  [P.researchGroup]: ['multi_select'],
  [P.epic]: ['rich_text'],
  [P.userStory]: ['rich_text'],
  [P.canvasEnv]: ['select'],
  [P.canvasVer]: ['rich_text'],
  [P.canvasUrl]: ['url'],
  [P.occurrences]: ['number', 'formula'],
  [P.parent]: ['relation'],
  [P.subItems]: ['relation'],
  [P.sourceBugId]: ['rich_text'],
  [P.reportedOn]: ['date'],
  [P.closedOn]: ['date'],
  [P.startedOn]: ['date'],
  [P.files]: ['files'],
  [P.workaround]: ['checkbox'],
  [P.clickupLink]: ['url']
});

export const STATUS_NAMES: Record<BugStatus, string> = {
  [BugStatus.TRIAGING]: 'Triaging',
  [BugStatus.NEEDS_CLARIFICATION]: 'Needs Clarification',
  [BugStatus.OPEN]: 'Open',
  [BugStatus.QUEUED]: 'Queued',
  [BugStatus.IN_PROGRESS]: 'In Progress',
  [BugStatus.IN_REVIEW]: 'In Review',
  [BugStatus.DUPLICATE]: 'Duplicate',
  [BugStatus.CANCELED]: 'Canceled',
  [BugStatus.COMPLETED]: 'Completed'
};
export const TYPE_NAMES: Record<BugType, string> = { [BugType.BUG]: 'Bug', [BugType.FEATURE]: 'Feature', [BugType.OTHER]: 'Other' };
export const IMPORTANCE_NAMES: Record<BugSeverity, string> = {
  [BugSeverity.BLOCKER]: 'Blocker',
  [BugSeverity.MAJOR]: 'Major',
  [BugSeverity.MINOR]: 'Minor',
  [BugSeverity.COSMETIC]: 'Cosmetic'
};
export const CANVAS_ENV_NAMES: Record<CanvasEnv, string> = { [CanvasEnv.PROD]: 'Prod', [CanvasEnv.STAGING]: 'Staging' };

/** Reverse lookup of the maps above: the enum key whose Notion name is `name`, or null. */
export function fromName<K extends string>(map: Record<K, string>, name: string | null | undefined): K | null {
  if (!name) return null;
  const hit = (Object.keys(map) as K[]).find((k) => map[k].toLowerCase() === name.toLowerCase());
  return hit ?? null;
}

/** Used for the form when Notion is not configured (R13), so reporting still works. */
export const DEFAULT_AREAS: readonly string[] = Object.freeze([
  'My Bench & protocols',
  'Canvas & workflow editor',
  'Catalog',
  'Lab Monitor',
  'Notifications & comments',
  'Accounts & roles',
  'Invoicing',
  'Navigation & layout',
  'Bug reporting',
  'Jobs',
  'Infrastructure & data'
]);
export const DEFAULT_SUB_AREAS: readonly string[] = Object.freeze([
  'Pricing',
  'Parameter',
  'Operation',
  'Inventory',
  'Filter',
  'Role Switch',
  'Notifications',
  'SOW',
  'Protocols.io',
  'Equipment',
  'Document',
  'Biosecurity',
  'Data'
]);

export type DetailKey = 'summary' | 'stepsToReproduce' | 'expected' | 'actual' | 'workaround' | 'proposedIdea' | 'otherNotes';
/** Page-body section headings, one `##` per field for the Type, empty ones holding the placeholder (R3, A4). */
export const DETAIL_HEADINGS: Record<DetailKey, string> = {
  summary: 'Brief summary',
  stepsToReproduce: 'Steps to reproduce',
  expected: 'Expected behavior',
  actual: 'Actual behavior',
  workaround: 'Workaround (If Applicable)',
  proposedIdea: 'Proposed idea',
  otherNotes: 'Other notes'
};
/** The Types a Canvas report can carry. Other exists only on rows staff create in Notion (A13). */
export type ReportableBugType = Exclude<BugType, BugType.OTHER>;
export const DETAIL_ORDER: Record<ReportableBugType, DetailKey[]> = {
  [BugType.BUG]: ['summary', 'stepsToReproduce', 'expected', 'actual', 'workaround', 'otherNotes'],
  [BugType.FEATURE]: ['summary', 'proposedIdea', 'otherNotes']
};
/** Written under a heading whose field was left empty, so every section is always there to fill in (A4). */
export const EMPTY_DETAIL_PLACEHOLDER = '_No information provided._';
export const ENVIRONMENT_HEADING = 'Environment';

export function normalizeNotionId(id: string): string {
  return String(id ?? '')
    .replace(/-/g, '')
    .toLowerCase();
}

export function parseCanvasEnv(raw: string | null | undefined): CanvasEnv | null {
  const v = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (v === 'prod' || v === 'production') return CanvasEnv.PROD;
  if (v === 'staging' || v === 'stage') return CanvasEnv.STAGING;
  return null;
}
