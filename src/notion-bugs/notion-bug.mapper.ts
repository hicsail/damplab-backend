import { BugSeverity } from '../bug-report/bug-report.model';
import { BugStatus, BugType, CanvasEnv } from './notion-bugs.enums';
import {
  CANVAS_ENV_NAMES,
  DETAIL_HEADINGS,
  DETAIL_ORDER,
  EMPTY_DETAIL_PLACEHOLDER,
  ENVIRONMENT_HEADING,
  fromName,
  IMPORTANCE_NAMES,
  P,
  STATUS_NAMES,
  TYPE_NAMES,
  ReportableBugType
} from './notion-bug-schema';
import type { DetailsShape } from './notion-blocks-markdown';

export type { DetailsShape };
export interface NotionFile {
  name: string;
  url: string;
  expiresAt: Date | null;
}
export interface NotionBugRow {
  id: string;
  name: string;
  type: BugType | null;
  status: BugStatus;
  importance: BugSeverity | null;
  areas: string[];
  subAreas: string[];
  owners: { id: string; name: string }[];
  reporterName: string | null;
  reporterEmail: string | null;
  reporterRole: string | null;
  researchGroups: string[];
  epic: string | null;
  userStory: string | null;
  canvasEnv: CanvasEnv | null;
  canvasVersion: string | null;
  canvasUrl: string | null;
  occurrences: number;
  parentId: string | null;
  subItemIds: string[];
  sourceBugId: string | null;
  reportedOn: Date | null;
  /** The Workaround checkbox; null for a Feature, an Other row, or when the column is absent. */
  hasWorkaround: boolean | null;
  closedOn: Date | null;
  updatedAt: Date;
  url: string | null;
  clickupUrl: string | null;
  dataSourceId: string | null;
  inTrash: boolean;
  files: NotionFile[];
}
export interface NotionComment {
  id: string;
  author: string;
  text: string;
  createdAt: Date;
  files: NotionFile[];
}
export interface RowInput {
  name: string;
  type: BugType;
  /** Bug only: written to the Workaround checkbox. */
  hasWorkaround?: boolean;
  importance: BugSeverity;
  areas: string[];
  subAreas: string[];
  canvasUrl: string | null;
  env: CanvasEnv;
  canvasVersion: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  reporterRole: string | null;
  reportedOn: Date;
  sourceBugId: string;
}

/** Notion rich text -> plain string. The one shared joiner; import it rather than rewriting it. */
export const richTextToPlain = (rt: any[] | null | undefined): string => (rt ?? []).map((t: any) => t?.plain_text ?? t?.text?.content ?? '').join('');
const prop = (page: any, name: string): any => page?.properties?.[name];
const text = (p: any): string => richTextToPlain(p?.title ?? p?.rich_text);
const nameOf = (p: any): string | null => p?.select?.name ?? p?.status?.name ?? null;
const multi = (p: any): string[] => (p?.multi_select ?? []).map((o: any) => o?.name).filter(Boolean);
const relation = (p: any): string[] => (p?.relation ?? []).map((r: any) => r?.id).filter(Boolean);
const date = (p: any): Date | null => (p?.date?.start ? new Date(p.date.start) : null);
const orNull = (s: string): string | null => (s.trim() ? s.trim() : null);

function filesOf(p: any): NotionFile[] {
  return (p?.files ?? [])
    .map((f: any) => ({
      name: String(f?.name ?? 'file'),
      url: f?.type === 'external' ? f?.external?.url : f?.file?.url,
      expiresAt: f?.file?.expiry_time ? new Date(f.file.expiry_time) : null
    }))
    .filter((f: NotionFile) => !!f.url);
}

/** The Workaround checkbox of a Bug row; null for a Feature or when the column is absent (A9). */
function workaroundOf(page: any): boolean | null {
  if (fromName(TYPE_NAMES, nameOf(prop(page, P.type))) !== BugType.BUG) return null;
  const v = prop(page, P.workaround)?.checkbox;
  return typeof v === 'boolean' ? v : null;
}

export function pageToRow(page: any): NotionBugRow {
  const occ = prop(page, P.occurrences);
  const occValue = Number(occ?.type === 'formula' ? occ?.formula?.number : occ?.number);
  return {
    id: String(page?.id ?? ''),
    name: orNull(text(prop(page, P.name))) ?? 'Untitled',
    type: fromName(TYPE_NAMES, nameOf(prop(page, P.type))),
    status: fromName(STATUS_NAMES, nameOf(prop(page, P.status))) ?? BugStatus.OPEN,
    importance: fromName(IMPORTANCE_NAMES, nameOf(prop(page, P.importance))),
    // A column still typed `select` reads as one area, so a half-migrated database does not blank the field.
    areas: multi(prop(page, P.area)).length ? multi(prop(page, P.area)) : [nameOf(prop(page, P.area))].filter((n): n is string => !!n),
    subAreas: multi(prop(page, P.subArea)),
    // Names come back only if the integration may read user info; otherwise just ids.
    owners: (prop(page, P.owner)?.people ?? []).map((u: any) => ({ id: String(u?.id ?? ''), name: u?.name || 'Notion user' })),
    reporterName: orNull(text(prop(page, P.reporter))),
    reporterEmail: prop(page, P.reporterEmail)?.email ?? null,
    reporterRole: nameOf(prop(page, P.reporterRole)),
    researchGroups: multi(prop(page, P.researchGroup)),
    epic: orNull(text(prop(page, P.epic))),
    userStory: orNull(text(prop(page, P.userStory))),
    canvasEnv: fromName(CANVAS_ENV_NAMES, nameOf(prop(page, P.canvasEnv))),
    canvasVersion: orNull(text(prop(page, P.canvasVer))),
    canvasUrl: prop(page, P.canvasUrl)?.url ?? null,
    occurrences: Number.isFinite(occValue) && occValue > 0 ? occValue : 1,
    parentId: relation(prop(page, P.parent))[0] ?? null,
    subItemIds: relation(prop(page, P.subItems)),
    sourceBugId: orNull(text(prop(page, P.sourceBugId))),
    reportedOn: date(prop(page, P.reportedOn)),
    hasWorkaround: workaroundOf(page),
    closedOn: date(prop(page, P.closedOn)),
    updatedAt: new Date(page?.last_edited_time ?? 0),
    url: page?.url ?? null,
    clickupUrl: prop(page, P.clickupLink)?.url ?? null,
    dataSourceId: page?.parent?.data_source_id ?? null,
    inTrash: Boolean(page?.in_trash || page?.archived),
    files: filesOf(prop(page, P.files))
  };
}

/** Notion caps one rich-text object at 2000 characters. */
export function richTextChunks(value: string, max = 2000): any[] {
  const s = String(value ?? '');
  const out: any[] = [];
  for (let i = 0; i < s.length; i += max) out.push({ type: 'text', text: { content: s.slice(i, i + max) } });
  return out;
}

const LAB_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** `YYYY-MM-DD` for the calendar day in the lab's timezone, so an evening report is not stamped tomorrow. */
export function labCalendarDate(d: Date): string {
  return LAB_DATE.format(d);
}

/** The intake columns of R3. Nothing else is written — not the deprecated, staff or relation columns. */
export function buildRowProperties(r: RowInput, opts: { occurrencesType: string | null }): Record<string, unknown> {
  const props: Record<string, unknown> = {
    [P.name]: { title: richTextChunks(r.name.slice(0, 120)) },
    [P.type]: { select: { name: TYPE_NAMES[r.type] } },
    [P.importance]: { select: { name: IMPORTANCE_NAMES[r.importance] } },
    [P.status]: { status: { name: STATUS_NAMES[BugStatus.TRIAGING] } }, // A12: intake lands in Triaging
    [P.canvasEnv]: { select: { name: CANVAS_ENV_NAMES[r.env] } },
    [P.reportedOn]: { date: { start: labCalendarDate(r.reportedOn) } },
    [P.sourceBugId]: { rich_text: richTextChunks(r.sourceBugId) },
    [P.area]: { multi_select: r.areas.map((name) => ({ name })) },
    [P.subArea]: { multi_select: r.subAreas.map((name) => ({ name })) }
  };
  if (r.type === BugType.BUG) props[P.workaround] = { checkbox: !!r.hasWorkaround };
  if (r.canvasUrl) props[P.canvasUrl] = { url: r.canvasUrl };
  if (r.canvasVersion) props[P.canvasVer] = { rich_text: richTextChunks(r.canvasVersion) };
  if (r.reporterName) props[P.reporter] = { rich_text: richTextChunks(r.reporterName) };
  if (r.reporterEmail) props[P.reporterEmail] = { email: r.reporterEmail };
  if (r.reporterRole) props[P.reporterRole] = { select: { name: r.reporterRole } };
  // Written as 1 only while the column is a plain number; once it is a formula, Notion counts.
  if (opts.occurrencesType === 'number') props[P.occurrences] = { number: 1 };
  return props;
}

const block = (type: 'heading_2' | 'paragraph', content: string): Record<string, unknown> => ({ object: 'block', type, [type]: { rich_text: richTextChunks(content) } });

export function buildBodyBlocks(details: DetailsShape, type: ReportableBugType, userAgent?: string | null): any[] {
  const blocks: any[] = [];
  for (const key of DETAIL_ORDER[type]) {
    const v = details[key]?.trim();
    blocks.push(block('heading_2', DETAIL_HEADINGS[key]), block('paragraph', v || EMPTY_DETAIL_PLACEHOLDER));
  }
  blocks.push(block('heading_2', ENVIRONMENT_HEADING), block('paragraph', describeUserAgent(userAgent)));
  return blocks;
}

export function describeUserAgent(ua?: string | null): string {
  const s = String(ua ?? '');
  const m = (re: RegExp): string | undefined => re.exec(s)?.[1];
  let browser = 'Unknown browser';
  if (m(/Edg\/(\d+)/)) browser = `Edge ${m(/Edg\/(\d+)/)}`;
  else if (m(/Firefox\/(\d+)/)) browser = `Firefox ${m(/Firefox\/(\d+)/)}`;
  else if (m(/Chrome\/(\d+)/)) browser = `Chrome ${m(/Chrome\/(\d+)/)}`;
  else if (/Safari\//.test(s) && m(/Version\/(\d+)/)) browser = `Safari ${m(/Version\/(\d+)/)}`;
  let os = 'unknown OS';
  if (/iPhone|iPad|iPod/.test(s)) os = 'iOS';
  else if (/Android/.test(s)) os = 'Android';
  else if (/Windows NT/.test(s)) os = 'Windows';
  else if (/Mac OS X/.test(s)) os = 'macOS';
  else if (/Linux/.test(s)) os = 'Linux';
  return `${browser} on ${os}`;
}

export function fileNameFromUrl(url?: string | null): string {
  try {
    const last = new URL(String(url)).pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : 'file';
  } catch {
    return 'file';
  }
}

/** S3 keys are `<prefix>/<uuid>-<safe name>`; the name is what Notion should show. */
export function fileNameFromKey(key: string): string {
  const last = String(key).split('/').pop() ?? 'file';
  return last.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, '') || 'file';
}

export function commentToBugComment(c: any): NotionComment {
  return {
    id: String(c?.id ?? ''),
    author: c?.display_name?.resolved_name || c?.created_by?.name || 'Notion user',
    text: richTextToPlain(c?.rich_text),
    createdAt: new Date(c?.created_time ?? 0),
    files: (c?.attachments ?? [])
      .map((a: any) => ({ name: fileNameFromUrl(a?.file?.url), url: a?.file?.url, expiresAt: a?.file?.expiry_time ? new Date(a.file.expiry_time) : null }))
      .filter((f: NotionFile) => !!f.url)
  };
}
