import { Injectable } from '@nestjs/common';
import { BugReport } from '../bug-report/bug-report.model';
import { NotificationService } from '../notification/notification.service';
import { NotificationEmailService } from '../notification/notification-email.service';
import { NotionBugRow } from './notion-bug.mapper';

export const BUG_RESOLVED = 'BUG_RESOLVED';

/** "Your report was resolved" (R10), honouring the reporter's preferences for in-app and email separately. */
@Injectable()
export class BugResolvedNotifier {
  constructor(private readonly notifications: NotificationService, private readonly email: NotificationEmailService) {}

  async notify(report: BugReport, row: NotionBugRow): Promise<void> {
    const recipientSub = report.reporterSub || (report.reporterEmail ? `email:${report.reporterEmail}` : null);
    if (!recipientSub) return;
    const name = report.name || row.name;
    const title = `Your report "${name}" was marked resolved`;
    const message = `The DAMP Lab team marked "${name}" resolved. Open it in Canvas to see the outcome, or comment if it is still happening.`;
    const link = `/bugs?id=${encodeURIComponent(row.id)}`;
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
      if (doc?._id) await this.notifications.markEmailSent(String(doc._id));
    }
  }
}
