import { ForbiddenException, HttpException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { BugReport } from '../bug-report/bug-report.model';
import { BugReportService } from '../bug-report/bug-report.service';
import { User } from '../auth/user.interface';
import { NotionApiError, NotionClient } from './notion.client';
import { NOTION_BUG_SETTINGS, NotionBugSettings } from './notion-bug-settings';
import { DEFAULT_AREAS, DEFAULT_SUB_AREAS, normalizeNotionId, P } from './notion-bug-schema';
import { commentToBugComment, NotionBugRow, pageToRow, richTextToPlain } from './notion-bug.mapper';
import { blocksToMarkdown, NotionBlock, parseDetails, unescapeMarkdown } from './notion-blocks-markdown';
import { BugViewer, isBugStaff, isMineRow, NOT_VISIBLE, RowScope, scopeRows, toBugItem } from './bug-visibility';
import { effectiveMaxBytes } from './bug-file-rules';
import { runNotionCheck } from './notion-check';
import { BugFormOptions, BugItem, BugItemDetail, BugTrackerStatus } from './notion-bugs.dto';

export interface BugSchemaInfo {
  title: string | null;
  areas: string[];
  subAreas: string[];
  researchGroups: string[];
  occurrencesType: string | null;
  /** True when Notion could not be read and nothing was cached: these are the built-in defaults (F14). */
  fromDefaults?: boolean;
}

const SCHEMA_TTL_MS = 5 * 60 * 1000;
const LIMIT_TTL_MS = 10 * 60 * 1000;
const STATUS_TTL_MS = 60 * 1000;
const BLOCK_FETCH_BUDGET = 25;
const isSummaryOnly = (viewer: BugViewer, scope: RowScope): boolean => !viewer.staff && scope.viaParent && !scope.isMine;
const UNAVAILABLE = 'The bug tracker is not available right now. Please try again in a minute.';

/** Reads from the Notion Bug Triage data source, scoped to the caller (R4). Never writes. */
@Injectable()
export class NotionBugsService {
  private readonly logger = new Logger(NotionBugsService.name);
  private listCache: { at: number; rows: NotionBugRow[] } | null = null;
  private schemaCache: { at: number; value: BugSchemaInfo } | null = null;
  private limitCache: { at: number; bytes: number } | null = null;
  private statusCache: { at: number; value: BugTrackerStatus } | null = null;

  constructor(private readonly client: NotionClient, @Inject(NOTION_BUG_SETTINGS) readonly settings: NotionBugSettings, private readonly reports: BugReportService) {}

  invalidateList(): void {
    this.listCache = null;
  }

  async listRows(): Promise<NotionBugRow[]> {
    if (!this.settings.configured) return [];
    if (this.listCache && Date.now() - this.listCache.at < this.settings.listCacheSeconds * 1000) return this.listCache.rows;
    const pages = await this.client.queryAll(this.settings.dataSourceId as string, { sorts: [{ timestamp: 'created_time', direction: 'descending' }] });
    const rows = pages.map(pageToRow);
    this.listCache = { at: Date.now(), rows };
    return rows;
  }

  async schemaInfo(): Promise<BugSchemaInfo> {
    if (!this.settings.configured) return { title: null, areas: [...DEFAULT_AREAS], subAreas: [...DEFAULT_SUB_AREAS], researchGroups: [], occurrencesType: 'number' };
    if (this.schemaCache && Date.now() - this.schemaCache.at < SCHEMA_TTL_MS) return this.schemaCache.value;
    let ds: any;
    try {
      ds = await this.client.getDataSource(this.settings.dataSourceId as string);
    } catch (err: any) {
      // R3/R13: an outage must not stop a report or empty the form. Stale cache first, then the defaults.
      if (this.schemaCache) {
        this.logger.warn(`Could not refresh the Notion schema; serving the cached one: ${err?.message}`);
        return this.schemaCache.value;
      }
      this.logger.warn(`Could not read the Notion schema; serving the built-in defaults: ${err?.message}`);
      return { title: null, areas: [...DEFAULT_AREAS], subAreas: [...DEFAULT_SUB_AREAS], researchGroups: [], occurrencesType: null, fromDefaults: true };
    }
    const props = ds?.properties ?? {};
    const options = (name: string): string[] => (props[name]?.select?.options ?? props[name]?.multi_select?.options ?? []).map((o: any) => o?.name).filter(Boolean);
    const value: BugSchemaInfo = {
      title: richTextToPlain(ds?.title) || null,
      areas: options(P.area),
      subAreas: options(P.subArea),
      researchGroups: options(P.researchGroup),
      occurrencesType: props[P.occurrences]?.type ?? null
    };
    if (!value.areas.length) {
      // F47: a readable database with no Areas options (the column was renamed or removed) is as unusable as an outage:
      // serve the defaults, lenient, and never cache them as the live schema. A missing column lands in "Not yet in Notion".
      this.logger.warn('The Notion database has no Areas options; serving the built-in defaults.');
      return { ...value, areas: [...DEFAULT_AREAS], subAreas: value.subAreas.length ? value.subAreas : [...DEFAULT_SUB_AREAS], fromDefaults: true };
    }
    this.schemaCache = { at: Date.now(), value };
    return value;
  }

  async maxUploadBytes(): Promise<number> {
    if (!this.settings.configured) return effectiveMaxBytes(null);
    if (this.limitCache && Date.now() - this.limitCache.at < LIMIT_TTL_MS) return this.limitCache.bytes;
    let bytes = effectiveMaxBytes(null);
    try {
      const me = await this.client.getMe();
      bytes = effectiveMaxBytes(me?.bot?.workspace_limits?.max_file_upload_size_in_bytes);
    } catch (err: any) {
      this.logger.warn(`Could not read the Notion upload limit: ${err?.message}`);
    }
    this.limitCache = { at: Date.now(), bytes };
    return bytes;
  }

  async viewerFor(user: User): Promise<BugViewer> {
    const ids = await this.reports.findIdsForReporter(user?.sub, user?.email);
    return { staff: isBugStaff(user), env: this.settings.env, myReportIds: new Set(ids) };
  }

  /** Non-staff never see Notion's own error text (it can name ids and integrations); the original is logged. */
  hideNotionError(err: unknown, user: User): never {
    if (err instanceof HttpException || isBugStaff(user)) throw err;
    this.logger.warn(`Bug tracker call failed for a non-staff caller: ${(err as any)?.message}`);
    throw new ServiceUnavailableException(UNAVAILABLE);
  }

  async listForUser(user: User): Promise<BugItem[]> {
    if (!this.settings.configured) return [];
    try {
      return await this.listScoped(user);
    } catch (err) {
      return this.hideNotionError(err, user);
    }
  }

  private async listScoped(user: User): Promise<BugItem[]> {
    const [viewer, rows] = await Promise.all([this.viewerFor(user), this.listRows()]);
    const scoped = scopeRows(rows, viewer);
    const ownEnvIds = scoped.filter((s) => s.row.canvasEnv === viewer.env && s.row.sourceBugId).map((s) => s.row.sourceBugId as string);
    const summaries = await this.reports.summariesByIds(ownEnvIds);
    // A merged parent is a summary for the caller (A7): never another person's text.
    return scoped.map((s) => toBugItem(s.row, viewer, s, (isSummaryOnly(viewer, s) ? null : s.row.canvasEnv === viewer.env && s.row.sourceBugId && summaries.get(s.row.sourceBugId)) || null));
  }

  /** One row, fresh from Notion, if the caller may see it. Missing, foreign and hidden all look the same (D8). */
  async rowForUser(id: string, user: User): Promise<{ row: NotionBugRow; viewer: BugViewer; scope: RowScope }> {
    if (!this.settings.configured) throw new ForbiddenException(NOT_VISIBLE);
    let page: any;
    try {
      page = await this.client.getPage(id);
    } catch (err) {
      if (err instanceof NotionApiError && [400, 403, 404].includes(err.status)) throw new ForbiddenException(NOT_VISIBLE);
      return this.hideNotionError(err, user);
    }
    const row = pageToRow(page);
    if (row.inTrash || !row.dataSourceId || normalizeNotionId(row.dataSourceId) !== normalizeNotionId(this.settings.dataSourceId as string)) {
      throw new ForbiddenException(NOT_VISIBLE);
    }
    const viewer = await this.viewerFor(user);
    const isMine = isMineRow(row, viewer);
    let viaParent = false;
    if (!isMine && !viewer.staff) {
      const rows = await this.listRows().catch((err) => this.hideNotionError(err, user));
      viaParent = rows.some((r) => r.parentId && normalizeNotionId(r.parentId) === normalizeNotionId(row.id) && isMineRow(r, viewer));
    }
    if (!viewer.staff && !isMine && !viaParent) throw new ForbiddenException(NOT_VISIBLE);
    return { row, viewer, scope: { isMine, viaParent } };
  }

  private async readBlocks(blockId: string, budget: { left: number }): Promise<NotionBlock[]> {
    const blocks: NotionBlock[] = await this.client.listBlockChildren(blockId);
    for (const b of blocks) {
      if (b.has_children && budget.left > 0 && b.type !== 'child_page' && b.type !== 'child_database') {
        budget.left--;
        b.children = await this.readBlocks(String(b.id), budget);
      }
    }
    return blocks;
  }

  /** R8: body, files and comments fetched live, never cached (Notion file URLs expire). */
  async detailForUser(id: string, user: User): Promise<BugItemDetail> {
    const { row, viewer, scope } = await this.rowForUser(id, user);
    if (isSummaryOnly(viewer, scope)) {
      // A7: no body, files or comments, and no Notion call for them.
      return { item: toBugItem(row, viewer, scope, null), bodyMarkdown: '', details: parseDetails(''), files: [], comments: [] };
    }
    let blocks: NotionBlock[];
    let comments: any[];
    try {
      [blocks, comments] = await Promise.all([this.readBlocks(row.id, { left: BLOCK_FETCH_BUDGET }), this.client.listComments(row.id)]);
    } catch (err) {
      return this.hideNotionError(err, user);
    }
    const bodyMarkdown = blocksToMarkdown(blocks);
    const details = parseDetails(bodyMarkdown);
    // BugItem.summary is plain text in every response (the UI cache merges list and detail by id):
    // the Mongo copy when this Canvas holds the report, else the Notion text with its escapes undone.
    const own = row.canvasEnv === viewer.env && row.sourceBugId ? (await this.reports.summariesByIds([row.sourceBugId])).get(row.sourceBugId) : null;
    const summary = own || (details.summary ? unescapeMarkdown(details.summary) : null);
    return {
      item: toBugItem(row, viewer, scope, summary),
      bodyMarkdown,
      details,
      files: row.files,
      comments: comments.map(commentToBugComment)
    };
  }

  async formOptions(): Promise<BugFormOptions> {
    const [schema, maxUploadBytes] = await Promise.all([this.schemaInfo(), this.maxUploadBytes()]);
    return { areas: schema.areas, subAreas: schema.subAreas, researchGroups: schema.researchGroups, maxUploadBytes, canvasEnv: this.settings.env };
  }

  /** The read-only check is three Notion calls, so it is cached for a minute; the write probe never is (F21). */
  async status(probeWrites: boolean): Promise<BugTrackerStatus> {
    if (!probeWrites && this.statusCache && Date.now() - this.statusCache.at < STATUS_TTL_MS) return this.statusCache.value;
    const value = await this.checkStatus(probeWrites);
    if (!probeWrites) this.statusCache = { at: Date.now(), value };
    return value;
  }

  private async checkStatus(probeWrites: boolean): Promise<BugTrackerStatus> {
    const r = await runNotionCheck(this.client, this.settings, { probeWrites });
    // `r.errors` holds only the failures with no structured field; the columns and statuses travel in their own arrays (F38, F42).
    return {
      configured: r.configured,
      reachable: r.reachable,
      botName: r.botName,
      dataSourceTitle: r.dataSourceTitle,
      canRead: r.canRead,
      canInsert: r.canInsert,
      canComment: r.canComment,
      maxUploadBytes: r.maxUploadBytes,
      missingProperties: r.missingProperties,
      statusMismatches: r.statusMismatches,
      error: r.errors.join(' ') || null
    };
  }

  pendingNotion(): Promise<BugReport[]> {
    return this.reports.findPendingNotion();
  }
}
