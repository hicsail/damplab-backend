import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BugReportModule } from '../bug-report/bug-report.module';
import { NotificationModule } from '../notification/notification.module';
import { NotionClient } from './notion.client';
import { NOTION_BUG_SETTINGS, NotionBugSettings, readNotionBugSettings } from './notion-bug-settings';
import { NotionBugsService } from './notion-bugs.service';
import { NotionBugWriterService } from './notion-bug-writer.service';
import { NotionBugsResolver } from './notion-bugs.resolver';
import { BugResolvedNotifier } from './bug-resolved-notifier';
import { BugClosedPoller } from './bug-closed-poller.service';

@Module({
  imports: [BugReportModule, NotificationModule],
  providers: [
    {
      provide: NOTION_BUG_SETTINGS,
      inject: [ConfigService],
      useFactory: (c: ConfigService): NotionBugSettings =>
        readNotionBugSettings({
          apiToken: c.get('notion.apiToken'),
          dataSourceId: c.get('notion.bugDataSourceId'),
          canvasEnv: c.get('canvas.env'),
          listCacheSeconds: c.get('notion.listCacheSeconds'),
          closedPollMinutes: c.get('notion.closedPollMinutes')
        })
    },
    { provide: NotionClient, inject: [ConfigService], useFactory: (c: ConfigService): NotionClient => new NotionClient({ token: c.get('notion.apiToken') }) },
    NotionBugsService,
    NotionBugWriterService,
    NotionBugsResolver,
    BugResolvedNotifier,
    BugClosedPoller
  ]
})
export class NotionBugsModule {}
