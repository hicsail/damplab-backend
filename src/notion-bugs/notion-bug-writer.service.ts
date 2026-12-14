import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { User } from '../auth/user.interface';
import { BugAttachment, BugReport, BugSeverity } from '../bug-report/bug-report.model';
import { BugReportService } from '../bug-report/bug-report.service';
import { BugReportAttachmentsService } from '../bug-report/bug-report-attachments.service';
import { BugAttachmentInput, BugAttachmentUpload, BugAttachmentUploadRequest } from '../bug-report/bug-report.dto';
import { NotionClient } from './notion.client';
import { NOTION_BUG_SETTINGS, NotionBugSettings } from './notion-bug-settings';
import { normalizeNotionId, P } from './notion-bug-schema';
import { BugType } from './notion-bugs.enums';
import { buildBodyBlocks, buildRowProperties, fileNameFromKey, NotionBugRow, pageToRow, richTextChunks } from './notion-bug.mapper';
import { assertBugFiles, MAX_COMMENT_FILES, MAX_REPORT_FILES } from './bug-file-rules';
import { normalizeReportInput } from './report-bug.validation';
import { commentAccess, commentKeyPrefix, isBugStaff, reportBelongsTo, reporterTierLabel, toBugItem } from './bug-visibility';
import { reportAreas } from '../bug-report/bug-report-areas';
import { NotionBugsService } from './notion-bugs.service';
import { BugComment, BugItem, ReportBugInput } from './notion-bugs.dto';

const COMMENT_MAX = 10000;
const NOTION_FILE_NAME_MAX = 100;

/**
 * Canvas's only writes to Notion: a new row at intake (with its Files), and comments (R5). Every
 * Notion failure at intake is logged and swallowed — the BugReport is already saved, and
 * "Not yet in Notion" offers Retry (R3).
 */
@Injectable()
export class NotionBugWriterService {
  private readonly logger = new Logger(NotionBugWriterService.name);

  constructor(
    private readonly client: NotionClient,
    @Inject(NOTION_BUG_SETTINGS) private readonly settings: NotionBugSettings,
    private readonly bugs: NotionBugsService,
    private readonly reports: BugReportService,
    private readonly attachments: BugReportAttachmentsService
  ) {}

  async report(input: ReportBugInput, user: User): Promise<BugReport> {
    const schema = await this.bugs.schemaInfo();
    const normalized = normalizeReportInput(input, { ...schema, lenient: !!schema.fromDefaults });
    const report = await this.reports.createReport(normalized, {
      sub: user?.sub || undefined,
      name: user?.name || user?.preferred_username || undefined,
      email: user?.email || undefined,
      role: reporterTierLabel(user)
    });
    await this.createRow(report);
    return (await this.reports.findById(String((report as any)._id))) ?? report;
  }

  async createRow(report: BugReport): Promise<string | null> {
    if (!this.settings.configured) return null;
    const id = String((report as any)._id);
    if (!(await this.reports.claimNotionInsert(id))) {
      this.logger.warn(`Bug report ${id} is already in Notion or has an insert in flight; not creating a row.`);
      return null;
    }
    const out = await this.insertClaimed(report);
    return out?.linked ? out.pageId : null;
  }

  /**
   * The claim on this report is held. Releases it only when no row was created. Resolves null when Notion did not
   * take the row, or the row's id and whether it was linked to the report (F57: a created row may fail to link).
   */
  private async insertClaimed(report: BugReport): Promise<{ pageId: string; linked: boolean } | null> {
    const id = String((report as any)._id);
    let page: any;
    try {
      const schema = await this.bugs.schemaInfo();
      // Canvas never stores Other (A13); a legacy report with no Type is a Bug.
      const type = report.type === BugType.FEATURE ? BugType.FEATURE : BugType.BUG;
      page = await this.client.createPage({
        parent: { type: 'data_source_id', data_source_id: this.settings.dataSourceId },
        properties: buildRowProperties(
          {
            name: report.name || report.description.slice(0, 120),
            type,
            hasWorkaround: report.hasWorkaround,
            importance: report.severity ?? BugSeverity.MINOR,
            areas: reportAreas(report),
            subAreas: report.subAreas ?? [],
            canvasUrl: report.canvasUrl ?? null,
            env: this.settings.env!,
            canvasVersion: report.canvasVersion ?? null,
            reporterName: report.reporterName ?? null,
            reporterEmail: report.reporterEmail ?? null,
            reporterRole: report.reporterRole ?? null,
            reportedOn: report.createdAt ? new Date(report.createdAt) : new Date(),
            sourceBugId: id
          },
          { occurrencesType: schema.occurrencesType }
        ),
        children: buildBodyBlocks(
          {
            summary: report.description,
            stepsToReproduce: report.stepsToReproduce,
            expected: report.expected,
            actual: report.actual,
            workaround: report.workaround,
            proposedIdea: report.proposedIdea,
            otherNotes: report.otherNotes
          },
          type,
          report.userAgent
        )
      });
    } catch (err: any) {
      this.logger.warn(`Could not create the Notion row for bug report ${id}: ${err?.message}`);
      await this.reports.releaseNotionClaim(id).catch(() => undefined);
      return null;
    }
    // The row exists from here on. Keep the claim so nothing creates a second one.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.reports.setNotionPageId(id, normalizeNotionId(page.id));
        this.bugs.invalidateList();
        return { pageId: page.id, linked: true };
      } catch (err: any) {
        this.logger.error(`Notion row ${page.id} was created for bug report ${id} but linking it failed (attempt ${attempt}): ${err?.message}`);
      }
    }
    return { pageId: page.id, linked: false };
  }

  private async ownReport(bugId: string, user: User): Promise<BugReport> {
    const report = await this.reports.findById(bugId);
    if (!report) throw new NotFoundException('Bug report not found.');
    if (!reportBelongsTo(report, user) && !isBugStaff(user)) throw new ForbiddenException('Only the reporter can attach files to this report.');
    return report;
  }

  async attachmentUploadUrls(bugId: string, files: BugAttachmentUploadRequest[], user: User): Promise<BugAttachmentUpload[]> {
    const report = await this.ownReport(bugId, user);
    const room = MAX_REPORT_FILES - (report.attachments?.length ?? 0);
    assertBugFiles(files, { maxCount: room, maxBytes: await this.bugs.maxUploadBytes() });
    return Promise.all(files.map((f) => this.attachments.createPresignedUploadAt(`bugs/${bugId}/attachments/`, f)));
  }

  async addAttachments(bugId: string, input: BugAttachmentInput[], user: User): Promise<BugReport> {
    const report = await this.ownReport(bugId, user);
    const prefix = `bugs/${bugId}/attachments/`;
    if (input.some((a) => !String(a.key).startsWith(prefix))) throw new ForbiddenException('That file was not uploaded for this report.');
    assertBugFiles(input, { maxCount: MAX_REPORT_FILES - (report.attachments?.length ?? 0), maxBytes: await this.bugs.maxUploadBytes() });
    const mapped: BugAttachment[] = input.map((a) => ({ filename: a.filename, key: a.key, contentType: a.contentType, size: a.size, uploadedAt: new Date() }));
    const updated = await this.reports.addAttachments(bugId, mapped);
    if (!updated) throw new BadRequestException('Unable to update bug report attachments.');
    await this.pushFiles(bugId, mapped);
    return updated;
  }

  /**
   * Copies uploads into the row's Files, always after what the row holds (a PATCH replaces the list, so the
   * held entries are passed back, which Notion keeps). Each file on its own (F46): one that fails stays out
   * and its key is recorded on the report as pending; the rest still reach the row. Every path that ends
   * without copying a file (no row, Notion unreachable, over the limit, a refused upload) records it as
   * pending. Returns the keys that are still pending after this attempt.
   */
  async pushFiles(reportId: string, attachments: BugAttachment[]): Promise<string[]> {
    if (!attachments.length) return [];
    const failed: string[] = [];
    try {
      const report = await this.reports.findById(reportId);
      if (!report?.notionPageId) {
        failed.push(...attachments.map((a) => a.key));
      } else {
        const page = await this.client.getPage(report.notionPageId);
        const held: any[] = page?.properties?.[P.files]?.files ?? [];
        const limit = await this.bugs.maxUploadBytes();
        const files: any[] = [];
        const copied: string[] = [];
        for (const a of attachments) {
          if (a.size > limit) {
            failed.push(a.key);
            this.logger.warn(`${a.filename || a.key} of bug report ${reportId} is over the ${limit} byte upload limit; left pending.`);
            continue;
          }
          try {
            const obj = await this.attachments.getObject(a.key);
            const name = (a.filename || fileNameFromKey(a.key)).slice(0, NOTION_FILE_NAME_MAX);
            const uploadId = await this.client.uploadFile(name, a.contentType || obj.contentType, obj.bytes);
            files.push({ type: 'file_upload', file_upload: { id: uploadId }, name });
            copied.push(a.key);
          } catch (err: any) {
            failed.push(a.key);
            this.logger.warn(`Could not copy ${a.filename || a.key} of bug report ${reportId} into Notion: ${err?.message}`);
          }
        }
        if (files.length) {
          try {
            await this.client.updatePage(report.notionPageId, { properties: { [P.files]: { files: [...held, ...files] } } });
            await this.reports.clearNotionFilesPending(reportId, copied).catch(() => undefined);
          } catch (err: any) {
            failed.push(...copied);
            this.logger.warn(`Could not attach the copied files of bug report ${reportId} to its Notion row: ${err?.message}`);
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`Could not copy files of bug report ${reportId} into Notion: ${err?.message}`);
      failed.push(...attachments.map((a) => a.key).filter((k) => !failed.includes(k)));
    }
    if (failed.length) await this.reports.addNotionFilesPending(reportId, failed).catch(() => undefined);
    return failed;
  }

  /**
   * Retry's one contract, on both paths (F53, F56): it resolves only when the report has its row and nothing is
   * pending. Otherwise it refuses naming the files still pending. A row created or linked before the refusal stays,
   * so the next Retry takes the linked path and never creates a second one.
   */
  async retry(reportId: string): Promise<BugItem> {
    const first = await this.reports.findById(reportId);
    if (!first) throw new NotFoundException('Bug report not found.');
    const pending = first.notionFilesPending ?? [];
    if (first.notionPageId && pending.length) {
      // F46: the row exists and some files never reached it. Re-push only those; never create a second row.
      if (!this.settings.configured) throw new ServiceUnavailableException('The bug tracker is not connected to Notion.');
      const toRetry = (first.attachments ?? []).filter((a) => pending.includes(a.key));
      await this.pushFilesOrRefuse(reportId, toRetry);
      return this.itemFor(first, first.notionPageId);
    }
    if (first.notionPageId) throw new BadRequestException('This report is already in Notion.');
    if (!this.settings.configured) throw new ServiceUnavailableException('The bug tracker is not connected to Notion.');
    // The shared database must never get a second row for one report: look for one by Source Bug ID,
    // then re-read the report (a first insert may have finished meanwhile) before creating.
    let existing: any[];
    try {
      existing = await this.client.queryAll(this.settings.dataSourceId as string, { filter: { property: P.sourceBugId, rich_text: { equals: reportId } } });
    } catch (err: any) {
      this.logger.warn(`Could not look for an existing Notion row of bug report ${reportId}: ${err?.message}`);
      throw new ServiceUnavailableException('Could not reach Notion to check for an existing row; try again later.');
    }
    const report = await this.reports.findById(reportId);
    if (!report) throw new NotFoundException('Bug report not found.');
    if (report.notionPageId) throw new BadRequestException('This report is already in Notion.');
    let pageId: string;
    if (existing.length) {
      pageId = String(existing[0].id);
      try {
        await this.reports.setNotionPageId(reportId, normalizeNotionId(pageId));
      } catch (err: any) {
        // F59: the row is in Notion; only the link write failed. Staff get a plain message, never the raw Mongo text.
        this.logger.error(`Notion row ${pageId} exists for bug report ${reportId} but linking it failed: ${err?.message}`);
        throw new ServiceUnavailableException('The Notion row exists but could not be linked to this report yet; try again in a minute.');
      }
      this.bugs.invalidateList();
    } else {
      if (!(await this.reports.claimNotionInsert(reportId))) {
        throw new ServiceUnavailableException('A Notion insert for this report is already in progress, try again shortly.');
      }
      const out = await this.insertClaimed(report);
      if (!out) throw new ServiceUnavailableException('Notion did not accept the row; try again later.');
      // F57: Notion took the row but the link failed. The claim stays, so a later Retry finds it by Source Bug ID.
      if (!out.linked) throw new ServiceUnavailableException('The Notion row was created but is not linked to this report yet. Retry in a couple of minutes to link it.');
      pageId = out.pageId;
    }
    // The row is linked from here on; a file that does not copy refuses this Retry, not the row (F56).
    await this.pushFilesOrRefuse(reportId, report.attachments ?? []);
    return this.itemFor(report, pageId);
  }

  /** Pushes the files, then refuses with the names of any still pending, so staff see why (F53, F56). */
  private async pushFilesOrRefuse(reportId: string, attachments: BugAttachment[]): Promise<void> {
    const still = await this.pushFiles(reportId, attachments);
    if (!still.length) return;
    const names = still.map((k) => attachments.find((a) => a.key === k)?.filename || fileNameFromKey(k));
    throw new ServiceUnavailableException(`${still.length} ${still.length === 1 ? 'file' : 'files'} still could not be copied to Notion: ${names.join(', ')}.`);
  }

  private async itemFor(report: BugReport, pageId: string): Promise<BugItem> {
    const row = pageToRow(await this.client.getPage(pageId));
    return toBugItem(row, { staff: true, env: this.settings.env, myReportIds: new Set() }, { isMine: false, viaParent: false }, report.description);
  }

  private async assertCanComment(id: string, user: User): Promise<NotionBugRow> {
    const { row, viewer, scope } = await this.bugs.rowForUser(id, user);
    const access = commentAccess(row, viewer, scope);
    if (!access.canComment) throw new ForbiddenException(access.reason);
    return row;
  }

  async commentUploadUrls(id: string, files: BugAttachmentUploadRequest[], user: User): Promise<BugAttachmentUpload[]> {
    const row = await this.assertCanComment(id, user);
    assertBugFiles(files, { maxCount: MAX_COMMENT_FILES, maxBytes: await this.bugs.maxUploadBytes() });
    return Promise.all(files.map((f) => this.attachments.createPresignedUploadAt(commentKeyPrefix(row.id), f)));
  }

  async addComment(id: string, body: string, attachmentKeys: string[] | null | undefined, user: User): Promise<BugComment> {
    const text = String(body ?? '').trim();
    if (!text) throw new BadRequestException('Comment cannot be empty.');
    if (text.length > COMMENT_MAX) throw new BadRequestException('Comment is too long (10,000 character limit).');
    const keys = attachmentKeys ?? [];
    if (keys.length > MAX_COMMENT_FILES) throw new BadRequestException('At most 3 files per comment.');
    const row = await this.assertCanComment(id, user);
    const prefix = commentKeyPrefix(row.id);
    if (keys.some((k) => !String(k).startsWith(prefix))) throw new ForbiddenException('That file was not uploaded for this item.');
    const limit = await this.bugs.maxUploadBytes();
    const uploadIds: string[] = [];
    for (const key of keys) {
      const obj = await this.attachments.getObject(key);
      if (obj.bytes.length > limit) throw new BadRequestException(`${fileNameFromKey(key)} is too large for Notion.`);
      uploadIds.push(await this.client.uploadFile(fileNameFromKey(key).slice(0, NOTION_FILE_NAME_MAX), obj.contentType, obj.bytes).catch((err: unknown) => this.bugs.hideNotionError(err, user)));
    }
    // Attribution from the verified token, never from client input (R8).
    const author = (user?.name || user?.preferred_username || user?.email || 'Canvas user').slice(0, 100);
    const created = await this.client
      .createComment({
        parent: { page_id: row.id },
        rich_text: richTextChunks(text),
        display_name: { type: 'custom', custom: { name: author } },
        ...(uploadIds.length ? { attachments: uploadIds.map((file_upload_id) => ({ type: 'file_upload', file_upload_id })) } : {})
      })
      .catch((err: unknown) => this.bugs.hideNotionError(err, user));
    const files = await Promise.all(keys.map(async (key) => ({ name: fileNameFromKey(key), url: (await this.attachments.createPresignedDownload(key)) ?? '' })));
    return { id: String(created?.id ?? ''), author, text, createdAt: new Date(created?.created_time ?? Date.now()), files };
  }
}
