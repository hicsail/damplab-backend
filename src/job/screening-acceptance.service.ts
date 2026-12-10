import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import { ScreeningAcceptance, ScreeningAcceptanceDocument } from './screening-acceptance.model';

export type NewScreeningAcceptance = Omit<ScreeningAcceptance, '_id'>;

/** Storage for `screening_acceptances`. Written by JobReviewService at acceptance; read by ScreeningRunResolver. */
@Injectable()
export class ScreeningAcceptanceService {
  constructor(@InjectModel(ScreeningAcceptance.name) private readonly model: Model<ScreeningAcceptanceDocument>) {}

  /** A duplicate `operationId` returns the row already written, so a resumed operation writes one record. */
  async createIdempotent(record: NewScreeningAcceptance): Promise<ScreeningAcceptance> {
    try {
      return (await this.model.create(record)) as unknown as ScreeningAcceptance;
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      const raced = await this.model.findOne({ operationId: record.operationId }).exec();
      if (!raced) throw error;
      return raced as unknown as ScreeningAcceptance;
    }
  }

  /** Newest first. */
  async findForJob(jobId: string): Promise<ScreeningAcceptance[]> {
    if (!mongoose.isValidObjectId(jobId)) return [];
    return (await this.model.find({ jobId }).sort({ acceptedAt: -1 }).exec()) as unknown as ScreeningAcceptance[];
  }
}
