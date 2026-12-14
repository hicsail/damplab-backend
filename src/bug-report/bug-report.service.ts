import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model } from 'mongoose';
import { BugAttachment, BugReport, BugReportDocument } from './bug-report.model';
import { BugReportsFilterInput } from './bug-report.dto';
import type { NormalizedReport } from '../notion-bugs/report-bug.validation';

export interface ReporterIdentity {
  sub?: string;
  name?: string;
  email?: string;
  role: string;
}

export const NOTION_CLAIM_TTL_MS = 2 * 60 * 1000;

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class BugReportService {
  constructor(@InjectModel(BugReport.name) private readonly bugReportModel: Model<BugReportDocument>) {}

  async findById(id: string): Promise<BugReport | null> {
    return this.bugReportModel.findById(id).exec();
  }

  async findAll(filter?: BugReportsFilterInput | null): Promise<BugReport[]> {
    const query: FilterQuery<BugReportDocument> = {};

    if (filter?.searchText) {
      query.description = { $regex: filter.searchText, $options: 'i' };
    }

    if (filter?.reporter) {
      const reporterRegex = { $regex: filter.reporter, $options: 'i' };
      query.$or = [{ reporterEmail: reporterRegex }, { reporterName: reporterRegex }];
    }

    if (filter?.severity) {
      query.severity = filter.severity;
    }

    if (filter?.tag) {
      query.tag = filter.tag;
    }

    return this.bugReportModel.find(query).sort({ createdAt: -1 }).exec();
  }

  async addAttachments(id: string, attachments: BugAttachment[]): Promise<BugReport | null> {
    return this.bugReportModel
      .findByIdAndUpdate(
        id,
        {
          $push: { attachments: { $each: attachments } }
        },
        { new: true }
      )
      .exec();
  }

  async createReport(r: NormalizedReport, reporter: ReporterIdentity): Promise<BugReport> {
    const created = new this.bugReportModel({
      type: r.type,
      name: r.name,
      description: r.details.summary,
      severity: r.importance,
      areas: r.areas,
      subAreas: r.subAreas,
      stepsToReproduce: r.details.stepsToReproduce,
      expected: r.details.expected,
      actual: r.details.actual,
      hasWorkaround: r.hasWorkaround,
      workaround: r.details.workaround,
      proposedIdea: r.details.proposedIdea,
      otherNotes: r.details.otherNotes,
      canvasUrl: r.canvasUrl ?? undefined,
      canvasVersion: r.canvasVersion ?? undefined,
      userAgent: r.userAgent ?? undefined,
      reporterSub: reporter.sub,
      reporterName: reporter.name,
      reporterEmail: reporter.email,
      reporterRole: reporter.role,
      notionPageId: null,
      closedNotifiedAt: null,
      createdAt: new Date()
    });
    return created.save();
  }

  /** Ids of the caller's reports: by sub, or by email on older reports that carry no sub (R4). */
  async findIdsForReporter(sub?: string | null, email?: string | null): Promise<string[]> {
    const or: FilterQuery<BugReportDocument>[] = [];
    if (sub) or.push({ reporterSub: sub });
    if (email) or.push({ reporterSub: { $in: [null, ''] }, reporterEmail: { $regex: `^${escapeRegex(email)}$`, $options: 'i' } } as any);
    if (!or.length) return [];
    const docs = await this.bugReportModel.find({ $or: or }, { _id: 1 }).lean().exec();
    return docs.map((d: any) => String(d._id));
  }

  async findByIds(ids: string[]): Promise<BugReport[]> {
    const valid = Array.from(new Set(ids.filter((id) => isValidObjectId(id))));
    if (!valid.length) return [];
    return this.bugReportModel.find({ _id: { $in: valid } }).exec();
  }

  async findByNotionPageIds(pageIds: string[]): Promise<BugReport[]> {
    if (!pageIds.length) return [];
    return this.bugReportModel.find({ notionPageId: { $in: pageIds } }).exec();
  }

  async summariesByIds(ids: string[]): Promise<Map<string, string>> {
    const valid = Array.from(new Set(ids.filter((id) => isValidObjectId(id))));
    if (!valid.length) return new Map();
    const docs = await this.bugReportModel
      .find({ _id: { $in: valid } }, { description: 1 })
      .lean()
      .exec();
    return new Map(docs.map((d: any) => [String(d._id), String(d.description ?? '')]));
  }

  async setNotionPageId(id: string, pageId: string): Promise<void> {
    await this.bugReportModel.updateOne({ _id: id }, { $set: { notionPageId: pageId } }).exec();
  }

  async addNotionFilesPending(id: string, keys: string[]): Promise<void> {
    if (keys.length) await this.bugReportModel.updateOne({ _id: id }, { $addToSet: { notionFilesPending: { $each: keys } } }).exec();
  }

  async clearNotionFilesPending(id: string, keys: string[]): Promise<void> {
    if (keys.length) await this.bugReportModel.updateOne({ _id: id }, { $pull: { notionFilesPending: { $in: keys } } }).exec();
  }

  /**
   * New-style reports (they have a name) that never reached Notion (D11), or reached it with files that were not
   * copied (F46). Legacy ones went to ClickUp.
   */
  async findPendingNotion(): Promise<BugReport[]> {
    return this.bugReportModel
      .find({ name: { $exists: true, $ne: null }, $or: [{ notionPageId: null }, { notionFilesPending: { $exists: true, $ne: [] } }] })
      .sort({ createdAt: -1 })
      .exec();
  }

  /** Atomically marks the report notified; null when another tick or instance already did (R10). */
  async claimClosedNotification(id: string): Promise<BugReport | null> {
    return this.bugReportModel.findOneAndUpdate({ _id: id, closedNotifiedAt: null }, { $set: { closedNotifiedAt: new Date() } }, { new: true }).exec();
  }

  /** Undoes a claim after the notification failed, so the next poll retries it. */
  async releaseClosedNotification(id: string): Promise<void> {
    await this.bugReportModel.updateOne({ _id: id }, { $unset: { closedNotifiedAt: '' } }).exec();
  }

  /**
   * Takes the right to insert this report's Notion row, atomically. Null when it is already linked or another
   * insert holds a claim younger than NOTION_CLAIM_TTL_MS (an older claim is treated as abandoned).
   */
  async claimNotionInsert(id: string): Promise<BugReport | null> {
    if (!isValidObjectId(id)) return null;
    const now = new Date();
    const stale = new Date(now.getTime() - NOTION_CLAIM_TTL_MS);
    return this.bugReportModel
      .findOneAndUpdate({ _id: id, notionPageId: null, $or: [{ notionClaimedAt: null }, { notionClaimedAt: { $lt: stale } }] }, { $set: { notionClaimedAt: now } }, { new: true })
      .exec();
  }

  async releaseNotionClaim(id: string): Promise<void> {
    await this.bugReportModel.updateOne({ _id: id }, { $unset: { notionClaimedAt: '' } }).exec();
  }
}
