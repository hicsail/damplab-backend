import { NotionApiError, NotionClient } from './notion.client';
import { NotionBugSettings } from './notion-bug-settings';
import { CANVAS_ENV_NAMES, EXPECTED_PROPERTY_TYPES, OPTIONAL_PROPERTIES, P, REQUIRED_PROPERTIES, STATUS_NAMES } from './notion-bug-schema';
import { BugStatus } from './notion-bugs.enums';

export interface NotionCheckResult {
  configured: boolean;
  reachable: boolean;
  botName: string | null;
  workspaceName: string | null;
  dataSourceTitle: string | null;
  canRead: boolean;
  canInsert: boolean;
  canComment: boolean;
  maxUploadBytes: number | null;
  missingProperties: string[];
  /** Optional columns the database lacks: a note, never an error (A10). */
  optionalMissing: string[];
  /** Where the database's Status options and Canvas's statuses disagree, one plain line each (A10). */
  statusMismatches: string[];
  /** Only the failures that have no structured field of their own (401, 404, a capability, a column type). `missingProperties` and `statusMismatches` are never repeated here; use `notionCheckFailed` for pass/fail. */
  errors: string[];
  probedWrites: boolean;
}

export const PROBE_TITLE = 'Canvas connection check — safe to delete';

const plain = (rt: any): string => (Array.isArray(rt) ? rt.map((t) => t?.plain_text ?? t?.text?.content ?? '').join('') : '');

export function explainNotionError(err: unknown, doing: string): string {
  if (err instanceof NotionApiError) {
    if (err.status === 401) return `Notion rejected the token while ${doing} (401). Check NOTION_API_TOKEN.`;
    if (err.status === 404) return `Notion could not find it while ${doing} (404). Connect the integration to the Bug Triage page, and check NOTION_BUG_DATA_SOURCE_ID and the workspace.`;
    if (err.status === 403) return `Notion refused ${doing} (403). Turn that capability on for the integration.`;
    if (err.status === 0) return `Could not reach Notion while ${doing}: ${err.message}`;
    return `Notion returned ${err.status} while ${doing}: ${err.message}`;
  }
  return `Unexpected error while ${doing}: ${(err as any)?.message ?? String(err)}`;
}

/**
 * Canvas's statuses against the database's, both ways. A database option Canvas does not know would
 * read as Open. Skipped when the column or its option list cannot be read (a missing column is
 * already reported).
 */
export function statusMismatches(statusProp: any): string[] {
  const options: unknown = statusProp?.status?.options;
  if (!Array.isArray(options)) return [];
  const have = options.map((o: any) => String(o?.name ?? '')).filter(Boolean);
  const known = Object.values(STATUS_NAMES);
  // A name differing only in case reads fine (the mapper is case-insensitive) but the poller's filter is exact (F45).
  const caseTwin = (n: string, among: string[]): string | undefined => among.find((k) => k !== n && k.toLowerCase() === n.toLowerCase());
  const caseOnly = have.filter((n) => !known.includes(n) && caseTwin(n, known));
  const caseOnlyCanvas = known.filter((n) => !have.includes(n) && caseTwin(n, have));
  return [
    ...known.filter((n) => !have.includes(n) && !caseOnlyCanvas.includes(n)).map((n) => `Canvas expects the status "${n}"; the database has no such option.`),
    ...have.filter((n) => !known.includes(n) && !caseOnly.includes(n)).map((n) => `The database status "${n}" is unknown to Canvas (it would show as Open).`),
    ...caseOnly.map((n) => `The database status "${n}" differs only in case from "${caseTwin(n, known)}"; rename it in Notion.`)
  ];
}

/**
 * The connection check behind `npm run notion:check` and `bugTrackerStatus` (R1). With
 * `probeWrites` it creates one row in this env, comments on it and trashes it (D4); without, it
 * writes nothing and `canInsert`/`canComment` stay false.
 */
export async function runNotionCheck(client: NotionClient, settings: NotionBugSettings, opts: { probeWrites: boolean }): Promise<NotionCheckResult> {
  const r: NotionCheckResult = {
    configured: settings.configured,
    reachable: false,
    botName: null,
    workspaceName: null,
    dataSourceTitle: null,
    canRead: false,
    canInsert: false,
    canComment: false,
    maxUploadBytes: null,
    missingProperties: [],
    optionalMissing: [],
    statusMismatches: [],
    errors: [],
    probedWrites: opts.probeWrites
  };
  if (!settings.configured) {
    r.errors.push(`Not configured. Missing or invalid: ${settings.missing.join(', ')}.`);
    return r;
  }
  const dataSourceId = settings.dataSourceId as string;
  try {
    const me = await client.getMe();
    r.reachable = true;
    r.botName = me?.name ?? null;
    r.workspaceName = me?.bot?.workspace_name ?? null;
    const limit = me?.bot?.workspace_limits?.max_file_upload_size_in_bytes;
    r.maxUploadBytes = typeof limit === 'number' ? limit : null;
  } catch (err) {
    r.errors.push(explainNotionError(err, 'checking the token'));
    return r;
  }
  try {
    const ds = await client.getDataSource(dataSourceId);
    r.dataSourceTitle = plain(ds?.title) || null;
    const have = Object.keys(ds?.properties ?? {});
    r.missingProperties = REQUIRED_PROPERTIES.filter((p) => !have.includes(p));
    const props = ds?.properties ?? {};
    r.optionalMissing = OPTIONAL_PROPERTIES.filter((p) => !have.includes(p));
    for (const name of [...REQUIRED_PROPERTIES, ...OPTIONAL_PROPERTIES]) {
      const expected = EXPECTED_PROPERTY_TYPES[name];
      const actual = props[name]?.type;
      if (!expected || !have.includes(name) || expected.includes(actual)) continue;
      r.errors.push(`Column ${name} is type ${actual ?? 'unknown'}, but Canvas expected ${expected.join(' or ')}; it would read as empty.`);
    }
    r.statusMismatches = statusMismatches(props[P.status]);
    await client.request('POST', `/data_sources/${dataSourceId}/query`, { page_size: 1 });
    r.canRead = true;
  } catch (err) {
    r.errors.push(explainNotionError(err, 'reading the data source'));
    return r;
  }
  if (!opts.probeWrites) return r;

  let probeId: string | null = null;
  try {
    const page = await client.createPage({
      parent: { type: 'data_source_id', data_source_id: dataSourceId },
      properties: {
        [P.name]: { title: [{ type: 'text', text: { content: PROBE_TITLE } }] },
        [P.canvasEnv]: { select: { name: CANVAS_ENV_NAMES[settings.env!] } },
        [P.status]: { status: { name: STATUS_NAMES[BugStatus.TRIAGING] } }
      }
    });
    probeId = page?.id ?? null;
    r.canInsert = !!probeId;
  } catch (err) {
    r.errors.push(explainNotionError(err, 'creating a row (Insert content)'));
  }
  if (probeId) {
    try {
      await client.createComment({ parent: { page_id: probeId }, rich_text: [{ type: 'text', text: { content: 'Connection check.' } }] });
      r.canComment = true;
    } catch (err) {
      r.errors.push(explainNotionError(err, 'commenting (Insert comments)'));
    }
    try {
      await client.updatePage(probeId, { in_trash: true });
    } catch (err) {
      r.errors.push(`Delete the row "${PROBE_TITLE}" in Notion by hand. ${explainNotionError(err, 'trashing the check row (Update content)')}`);
    }
  }
  return r;
}

/** True when anything failed: the unstructured errors, or a structured failure. The CLI's exit code reads this. */
export const notionCheckFailed = (r: NotionCheckResult): boolean => r.errors.length > 0 || r.missingProperties.length > 0 || r.statusMismatches.length > 0;

const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;

export function formatNotionCheck(r: NotionCheckResult): string[] {
  const write = (ok: boolean): string => (!r.probedWrites ? 'skipped (--read-only)' : ok ? 'ok' : 'FAILED');
  const lines: string[] = [];
  if (r.configured) {
    lines.push(`Bot: ${r.botName ?? '?'}${r.workspaceName ? ` (${r.workspaceName})` : ''}`);
    lines.push(`Data source: ${r.dataSourceTitle ?? '?'}`);
    lines.push(`Read: ${r.canRead ? 'ok' : 'FAILED'}`);
    lines.push(`Create a row: ${write(r.canInsert)}`);
    lines.push(`Comment: ${write(r.canComment)}`);
    lines.push(`Upload limit: ${r.maxUploadBytes ? mb(r.maxUploadBytes) : 'unknown'}`);
    lines.push(`Missing properties: ${r.missingProperties.length ? r.missingProperties.join(', ') : 'none'}`);
    if (r.optionalMissing.length) lines.push(`Optional columns not in this database (shown as empty): ${r.optionalMissing.join(', ')}`);
  }
  if (r.missingProperties.length) lines.push(`✗ The database lacks these columns: ${r.missingProperties.join(', ')}.`);
  for (const m of r.statusMismatches) lines.push(`✗ ${m}`);
  for (const e of r.errors) lines.push(`✗ ${e}`);
  if (!notionCheckFailed(r)) lines.push('All checks passed.');
  return lines;
}
