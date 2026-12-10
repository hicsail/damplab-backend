import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import { normalizeSequenceString } from './job-screening.util';
import { ScreeningRunSequenceText, ScreeningRunSequenceTextDocument } from './screening-run-sequence.model';

/** Storage for `screening_run_sequences`. Written by JobScreeningService apart from the run; read by ScreeningRunResolver. */
@Injectable()
export class ScreeningRunSequenceService {
  constructor(@InjectModel(ScreeningRunSequenceText.name) private readonly model: Model<ScreeningRunSequenceTextDocument>) {}

  /** One document per target, normalized as the providers receive it. Throws on a write failure: the caller keeps it apart from the run. */
  async keep(runId: string, jobId: string, targets: Array<{ name: string; seq: string }>): Promise<void> {
    if (targets.length === 0) return;
    await this.model.insertMany(targets.map((t, position) => ({ runId: new mongoose.Types.ObjectId(runId), jobId, name: t.name, sequence: normalizeSequenceString(t.seq), position })));
  }

  /** In the order the run screened them. */
  async findForRun(runId: string): Promise<ScreeningRunSequenceText[]> {
    if (!mongoose.isValidObjectId(runId)) return [];
    return (await this.model.find({ runId }).sort({ position: 1 }).exec()) as unknown as ScreeningRunSequenceText[];
  }
}
