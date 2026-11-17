import { UseGuards } from '@nestjs/common';
import { Args, ID, Query, Resolver } from '@nestjs/graphql';
import { AuthRolesGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { User } from '../auth/user.interface';
import { Permission } from '../auth/permissions/permission.enum';
import { RequirePermission } from '../auth/permissions/permissions.decorator';
import { BugReport } from '../bug-report/bug-report.model';
import { NotionBugsService } from './notion-bugs.service';
import { BugFormOptions, BugItem, BugItemDetail, BugTrackerStatus } from './notion-bugs.dto';

/**
 * The bug tracker. Canvas reports and comments; it never edits a row (R5). The reads are on the
 * baseline `bugs:report` and scoped inside NotionBugsService (R4). Task 7 adds the mutations and
 * NotionBugWriterService as a second constructor argument.
 */
@Resolver()
@UseGuards(AuthRolesGuard)
export class NotionBugsResolver {
  constructor(private readonly bugs: NotionBugsService) {}

  @Query(() => [BugItem], { description: 'Bug tracker rows the caller may see: their own in this env, or every row with bugbacklog:view.' })
  @RequirePermission(Permission.BugsReport)
  bugItems(@CurrentUser() user: User): Promise<BugItem[]> {
    return this.bugs.listForUser(user);
  }

  @Query(() => BugItemDetail, { description: 'One row with its body, files and comments, fetched live.' })
  @RequirePermission(Permission.BugsReport)
  bugItem(@Args('id', { type: () => ID }) id: string, @CurrentUser() user: User): Promise<BugItemDetail> {
    return this.bugs.detailForUser(id, user);
  }

  @Query(() => BugFormOptions, { description: 'Area and Sub-area options (live from Notion), the upload limit and this env.' })
  @RequirePermission(Permission.BugsReport)
  bugFormOptions(): Promise<BugFormOptions> {
    return this.bugs.formOptions();
  }

  @Query(() => BugTrackerStatus, { description: 'Staff: is Notion connected? probeWrites creates, comments on and trashes one test row.' })
  @RequirePermission(Permission.BugBacklogView)
  bugTrackerStatus(@Args('probeWrites', { type: () => Boolean, defaultValue: false }) probeWrites: boolean): Promise<BugTrackerStatus> {
    return this.bugs.status(probeWrites);
  }

  @Query(() => [BugReport], { description: 'Staff: reports saved in Canvas that never reached Notion.' })
  @RequirePermission(Permission.BugBacklogView)
  bugReportsPendingNotion(): Promise<BugReport[]> {
    return this.bugs.pendingNotion();
  }
}
