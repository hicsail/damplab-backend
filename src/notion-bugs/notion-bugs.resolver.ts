import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { AuthRolesGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { User } from '../auth/user.interface';
import { Permission } from '../auth/permissions/permission.enum';
import { RequirePermission } from '../auth/permissions/permissions.decorator';
import { BugReport } from '../bug-report/bug-report.model';
import { BugAttachmentInput, BugAttachmentUpload, BugAttachmentUploadRequest } from '../bug-report/bug-report.dto';
import { NotionBugsService } from './notion-bugs.service';
import { NotionBugWriterService } from './notion-bug-writer.service';
import { BugComment, BugFormOptions, BugItem, BugItemDetail, BugTrackerStatus, ReportBugInput } from './notion-bugs.dto';

/**
 * The bug tracker. Canvas reports and comments; it never edits a row (R5). The reads are on the
 * baseline `bugs:report` and scoped inside NotionBugsService (R4). The mutations delegate to
 * NotionBugWriterService (report, files, comments).
 */
@Resolver()
@UseGuards(AuthRolesGuard)
export class NotionBugsResolver {
  constructor(private readonly bugs: NotionBugsService, private readonly writer: NotionBugWriterService) {}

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

  @Query(() => [BugReport], { description: 'Staff: reports saved in Canvas that never reached Notion, or whose files were not all copied to it.' })
  @RequirePermission(Permission.BugBacklogView)
  bugReportsPendingNotion(): Promise<BugReport[]> {
    return this.bugs.pendingNotion();
  }

  @Mutation(() => BugReport, { description: 'File a bug or idea. Saved in Canvas, then a Notion row is created (R3).' })
  @RequirePermission(Permission.BugsReport)
  reportBug(@Args('input', { type: () => ReportBugInput }) input: ReportBugInput, @CurrentUser() user: User): Promise<BugReport> {
    return this.writer.report(input, user);
  }

  @Mutation(() => [BugAttachmentUpload], { description: 'Presigned S3 URLs for files on your own report.' })
  @RequirePermission(Permission.BugsReport)
  createBugAttachmentUploadUrls(
    @Args('bugId', { type: () => ID }) bugId: string,
    @Args('files', { type: () => [BugAttachmentUploadRequest] }) files: BugAttachmentUploadRequest[],
    @CurrentUser() user: User
  ): Promise<BugAttachmentUpload[]> {
    return this.writer.attachmentUploadUrls(bugId, files, user);
  }

  @Mutation(() => BugReport, { description: 'Record uploaded files on your own report and copy them into its Notion row.' })
  @RequirePermission(Permission.BugsReport)
  addBugAttachments(
    @Args('bugId', { type: () => ID }) bugId: string,
    @Args('attachments', { type: () => [BugAttachmentInput] }) attachments: BugAttachmentInput[],
    @CurrentUser() user: User
  ): Promise<BugReport> {
    return this.writer.addAttachments(bugId, attachments, user);
  }

  @Mutation(() => BugItem, { description: 'Staff: create the Notion row for a report that never reached Notion, or copy its files that were not.' })
  @RequirePermission(Permission.BugBacklogView)
  retryBugToNotion(@Args('bugReportId', { type: () => ID }) bugReportId: string): Promise<BugItem> {
    return this.writer.retry(bugReportId);
  }

  @Mutation(() => [BugAttachmentUpload], { description: 'Presigned S3 URLs for up to 3 comment files.' })
  @RequirePermission(Permission.BugsReport)
  createBugCommentUploadUrls(
    @Args('id', { type: () => ID }) id: string,
    @Args('files', { type: () => [BugAttachmentUploadRequest] }) files: BugAttachmentUploadRequest[],
    @CurrentUser() user: User
  ): Promise<BugAttachmentUpload[]> {
    return this.writer.commentUploadUrls(id, files, user);
  }

  @Mutation(() => BugComment, { description: "Comment on a row you can see, in this Canvas's env (R6). Posted under your name." })
  @RequirePermission(Permission.BugsReport)
  addBugComment(
    @Args('id', { type: () => ID }) id: string,
    @Args('body') body: string,
    @Args('attachmentKeys', { type: () => [String], nullable: true }) attachmentKeys: string[] | null,
    @CurrentUser() user: User
  ): Promise<BugComment> {
    return this.writer.addComment(id, body, attachmentKeys, user);
  }
}
