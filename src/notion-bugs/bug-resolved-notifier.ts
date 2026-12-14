import { Injectable, Logger } from '@nestjs/common';
import { BugReport } from '../bug-report/bug-report.model';
import { NotificationService } from '../notification/notification.service';
import { NotificationEmailService } from '../notification/notification-email.service';
import { NotionBugRow } from './notion-bug.mapper';

export const BUG_RESOLVED = 'BUG_RESOLVED';

/** "Your report was resolved" (R10), honouring the reporter's preferences for in-app and email separately. */
@Injectable()
export class BugResolvedNotifier {
  private readonly logger = new Logger(BugResolvedNotifier.name);

  constructor(private readonly notifications: NotificationService, private readonly email: NotificationEmailService) {}

  async notify(report: BugReport, row: NotionBugRow): Promise<void> {
    const recipientSub = report.reporterSub || (report.reporterEmail ? `email:${report.reporterEmail}` : null);
    if (!recipientSub) return;
    const name = report.name || row.name;
    const title = `Your report "${name}" was marked resolved`;
    const message = `The DAMP Lab team marked "${name}" resolved. Open it in Canvas to see the outcome, or comment if it is still happening.`;
    // A merged parent is only a summary for its children's reporters (A7): link their own row when it is in Notion.
    const link = `/bugs?id=${encodeURIComponent(report.notionPageId || row.id)}`;
    const prefs = await this.notifications.getPreferences(recipientSub);

    let doc: any = null;
    if (!prefs.inAppDisabledEventTypes.includes(BUG_RESOLVED)) {
      doc = await this.notifications.createIdempotent({
        recipientSub,
        recipientEmail: report.reporterEmail,
        eventType: BUG_RESOLVED,
        title,
        message,
        link,
        actorDisplayName: 'DAMP Lab team',
        operationId: `${BUG_RESOLVED}:${String((report as any)._id)}`
      });
    }
    if (report.reporterEmail && !prefs.emailDisabledEventTypes.includes(BUG_RESOLVED)) {
      this.email.send({ to: report.reporterEmail, subject: `[DampLab] ${title}`, title, message, link });
      // The email is out. A failure from here on must not throw, or the poller releases its claim and mails again (R10).
      if (doc?._id) {
        try {
          await this.notifications.markEmailSent(String(doc._id));
        } catch (err: any) {
          this.logger.error(`Resolved email for report ${String((report as any)._id)} was sent but could not be recorded: ${err?.message}`);
        }
      }
    }
  }
}
