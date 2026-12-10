import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BugReportService } from '../bug-report/bug-report.service';
import { NotionClient } from './notion.client';
import { NOTION_BUG_SETTINGS, NotionBugSettings } from './notion-bug-settings';
import { CANVAS_ENV_NAMES, normalizeNotionId, P, STATUS_NAMES } from './notion-bug-schema';
import { BugStatus } from './notion-bugs.enums';
import { NotionBugRow, pageToRow } from './notion-bug.mapper';
import { tierLabelHoldsBacklogView } from './bug-visibility';
import { BugResolvedNotifier } from './bug-resolved-notifier';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Polls, rather than takes webhooks: one integration serves both envs and needs no public URL.
 * Each tick is one cheap query: Completed rows of this env with no Parent item, edited in the last day.
 * A duplicate (has a Parent item) never notifies on its own (R7); its reporter hears when the parent is completed.
 * A page's relation property lists at most 25 entries, so a parent with more duplicates notifies the first 25.
 */
@Injectable()
export class BugClosedPoller implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BugClosedPoller.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  /** Sub-item page → its Source Bug ID in this env (null otherwise). Immutable enough to keep. */
  private readonly subItemSource = new Map<string, string | null>();

  constructor(
    private readonly client: NotionClient,
    @Inject(NOTION_BUG_SETTINGS) private readonly settings: NotionBugSettings,
    private readonly reports: BugReportService,
    private readonly notifier: BugResolvedNotifier
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.start();
  }

  /** Starts the interval unless Notion is not configured (R13). Separate from onModuleInit so tests can drive it. */
  start(): void {
    if (!this.settings.configured) {
      this.logger.log('Notion bug tracking is not configured; the closed-bug poller is off.');
      return;
    }
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.settings.closedPollMinutes * 60 * 1000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(now: Date = new Date()): Promise<number> {
    if (this.running || !this.settings.configured) return 0;
    this.running = true;
    let sent = 0;
    try {
      const pages = await this.client.queryAll(this.settings.dataSourceId as string, {
        filter: {
          and: [
            { property: P.status, status: { equals: STATUS_NAMES[BugStatus.COMPLETED] } },
            { property: P.canvasEnv, select: { equals: CANVAS_ENV_NAMES[this.settings.env!] } },
            { property: P.parent, relation: { is_empty: true } },
            { timestamp: 'last_edited_time', last_edited_time: { on_or_after: new Date(now.getTime() - DAY_MS).toISOString() } }
          ]
        }
      });
      for (const page of pages) {
        const row = pageToRow(page);
        const ids: string[] = [];
        if (row.sourceBugId) ids.push(row.sourceBugId);
        ids.push(...(await this.subItemSourceIds(row.subItemIds)));
        for (const report of await this.reports.findByIds(ids)) {
          if (report.closedNotifiedAt) continue;
          if (tierLabelHoldsBacklogView(report.reporterRole)) continue; // staff follow Notion's own notifications
          if (await this.notifyOne(report, row)) sent++;
        }
      }
    } catch (err: any) {
      this.logger.warn(`Closed-bug poll failed: ${err?.message}`);
    } finally {
      this.running = false;
    }
    return sent;
  }

  /** Claims then notifies one report; a failure releases the claim so the next tick retries, and never stops the tick. */
  private async notifyOne(report: any, row: NotionBugRow): Promise<boolean> {
    const id = String(report._id);
    let claimed: unknown = null;
    try {
      claimed = await this.reports.claimClosedNotification(id);
      if (!claimed) return false;
      await this.notifier.notify(claimed as any, row);
      return true;
    } catch (err: any) {
      this.logger.warn(`Closed-bug notification for report ${id} failed: ${err?.message}`);
      if (claimed) {
        try {
          await this.reports.releaseClosedNotification(id);
        } catch (releaseErr: any) {
          this.logger.error(`Could not release the closed-bug claim on report ${id}: ${releaseErr?.message}`);
        }
      }
      return false;
    }
  }

  /** Source Bug IDs of a row's Sub-items: from Mongo by notionPageId, else from the page itself (migrated rows). */
  private async subItemSourceIds(subIds: string[]): Promise<string[]> {
    if (!subIds.length) return [];
    const known = await this.reports.findByNotionPageIds(subIds.map(normalizeNotionId));
    const out = known.map((r) => String((r as any)._id));
    const matched = new Set(known.map((r) => normalizeNotionId(String(r.notionPageId))));
    for (const id of subIds) {
      const key = normalizeNotionId(id);
      if (matched.has(key)) continue;
      if (!this.subItemSource.has(key)) {
        try {
          const sub = pageToRow(await this.client.getPage(id));
          this.subItemSource.set(key, sub.canvasEnv === this.settings.env ? sub.sourceBugId : null);
        } catch {
          continue;
        }
      }
      const source = this.subItemSource.get(key);
      if (source) out.push(source);
    }
    return out;
  }
}
