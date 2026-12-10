import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { KycCheck, KycCheckDocument } from './kyc-check.model';
import { CustomerScreeningStatus } from './screening-run.model';

export interface NewKycCheck {
  jobId: string;
  customerEmail: string;
  name: string;
  company: string;
  email: string | null;
  detailsFingerprint: string;
  screenId: string | null;
  status: CustomerScreeningStatus;
  requesterId: string | null;
  verdict: string | null;
  decisionStatus: string | null;
  checks: unknown;
  counts: Record<string, unknown> | null;
  raw: Record<string, unknown> | null;
  detail: string | null;
  triggeredBy: string | null;
  startedAt: Date;
  completedAt: Date | null;
}

export type KycCheckPatch = Partial<Pick<KycCheck, 'status' | 'requesterId' | 'verdict' | 'decisionStatus' | 'checks' | 'counts' | 'raw' | 'detail' | 'completedAt'>>;

@Injectable()
export class KycCheckService {
  constructor(@InjectModel(KycCheck.name) private readonly model: Model<KycCheckDocument>) {}

  async create(check: NewKycCheck): Promise<KycCheck> {
    return (await this.model.create(check)) as unknown as KycCheck;
  }

  async update(id: string, patch: KycCheckPatch): Promise<void> {
    // An empty $set is an error in Mongo; nothing to change is not.
    if (Object.keys(patch).length === 0) return;
    await this.model.updateOne({ _id: id }, { $set: patch }).exec();
  }

  /** The customer's newest check, from any job. A blank email matches nothing, so jobs without one never pool. */
  async findNewestForEmail(customerEmail: string): Promise<KycCheck | null> {
    if (!customerEmail) return null;
    return (await this.model.findOne({ customerEmail }).sort({ startedAt: -1 }).exec()) as unknown as KycCheck | null;
  }
}
