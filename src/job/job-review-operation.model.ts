import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Document } from 'mongoose';
import { JobReviewDecision } from './dto/review-job.input';
import { CustomerActionRequired, JobState } from './job.model';
import type { AcceptanceSnapshot } from './screening-acceptance.util';

export enum JobReviewCommandKind {
  REVIEW = 'REVIEW',
  RESPOND = 'RESPOND',
  /** Staff take a job back from the customer, restoring the graph they were handed. */
  WITHDRAW_FROM_CUSTOMER = 'WITHDRAW_FROM_CUSTOMER',
  /** Staff reopen an accepted spec so it can be edited again. */
  WITHDRAW_ACCEPTANCE = 'WITHDRAW_ACCEPTANCE',
  /** The customer declines what the lab asked them to approve, handing the job back. */
  REJECT = 'REJECT',
  /** The customer abandons the job outright. Terminal. */
  CANCEL = 'CANCEL',
  /** The customer asks for the workflow editor. Grants nothing by itself. */
  REQUEST_EDIT_ACCESS = 'REQUEST_EDIT_ACCESS'
}

export enum JobReviewOperationStatus {
  PENDING = 'PENDING',
  APPLIED = 'APPLIED',
  FINALIZING = 'FINALIZING',
  COMPENSATING = 'COMPENSATING',
  COMPLETE = 'COMPLETE',
  COMPENSATED = 'COMPENSATED',
  CONFLICTED = 'CONFLICTED'
}

@Schema({ collection: 'job_review_operations', timestamps: true })
export class JobReviewOperation {
  @Prop({ type: String, required: true })
  operationId: string;

  @Prop({ type: String, required: true })
  jobId: string;

  @Prop({ type: String, required: true, enum: JobReviewCommandKind })
  commandKind: JobReviewCommandKind;

  @Prop({ type: String, required: true })
  payloadHash: string;

  @Prop({ type: String, required: true })
  actorSub: string;

  @Prop({ type: String, required: true })
  actorName: string;

  /**
   * The actor's org/team at the moment the command was issued, so a resumed
   * operation stamps its version exactly as the original attempt would have —
   * even if the actor's tier changed in between. See `jobVersionAuthorOrg`.
   */
  @Prop({ type: String, required: false, default: '' })
  actorOrg?: string;

  @Prop({ type: String, required: false, enum: JobReviewDecision })
  decision?: JobReviewDecision;

  @Prop({ type: String, required: false, enum: CustomerActionRequired })
  responseAction?: CustomerActionRequired;

  @Prop({ type: String, required: false })
  normalizedMessage?: string;

  /** ACCEPT only: the reviewer asked to accept whatever screening says. */
  @Prop({ type: Boolean, required: false })
  screeningOverrideRequested?: boolean;

  /**
   * ACCEPT only: screening had not cleared the job when it was written, and the override let it
   * through. Set before the job write, so history and activity read it on a resumed operation.
   */
  @Prop({ type: Boolean, required: false })
  screeningOverridden?: boolean;

  /** The gate message the override passed, stored with `screeningOverridden` so a resumed operation writes the same staff-only entry. */
  @Prop({ type: String, required: false })
  screeningOverrideMessage?: string | null;

  /**
   * ACCEPT from SUBMITTED or CHANGES_REQUESTED only: the gate and the run and KYC check it was decided on
   * (`AcceptanceSnapshot`), persisted before the job write so a resumed operation writes the same acceptance
   * record. Absent on a re-accept, on other decisions, and on operations journaled before the record existed.
   */
  @Prop({ type: mongoose.Schema.Types.Mixed, required: false })
  screeningSnapshot?: AcceptanceSnapshot;

  /**
   * The content version this command puts the graph back to, captured when the
   * command was journaled so a retry restores the same one.
   *
   * A withdrawal restores the handover baseline stamped on the job; a customer
   * rejection restores the version they last put forward, before the lab's
   * changes. Absent when there is nothing to undo.
   */
  @Prop({ type: Number, required: false })
  restoreVersionNumber?: number;

  @Prop({ type: Number, required: false })
  originalHandoverVersionNumber?: number | null;

  @Prop({ type: Number, required: true, enum: JobState })
  originalState: JobState;

  @Prop({ type: String, required: false, enum: CustomerActionRequired })
  originalCustomerActionRequired?: CustomerActionRequired | null;

  @Prop({ type: Number, required: false })
  originalAcceptedJobVersionNumber?: number | null;

  @Prop({ type: String, required: false })
  originalAcceptedBillingFingerprint?: string | null;

  @Prop({ type: Date, required: false })
  originalAcceptedAt?: Date | null;

  @Prop({ type: String, required: false })
  originalAcceptedBy?: string | null;

  @Prop({ type: String, required: false })
  originalReviewOperationId?: string | null;

  @Prop({ type: Number, required: false })
  selectedAcceptedVersionNumber?: number;

  /** The content version handed to the customer by this request-changes decision. */
  @Prop({ type: Number, required: false })
  selectedHandoverVersionNumber?: number;

  @Prop({ type: String, required: false })
  selectedBillingFingerprint?: string;

  @Prop({ type: String, required: true, enum: JobReviewOperationStatus, default: JobReviewOperationStatus.PENDING })
  status: JobReviewOperationStatus;

  @Prop({ type: Date, required: false })
  jobWrittenAt?: Date;

  @Prop({ type: Date, required: false })
  historyWrittenAt?: Date;

  @Prop({ type: Date, required: false })
  restoreWrittenAt?: Date;

  @Prop({ type: Date, required: false })
  publishedAt?: Date;

  @Prop({ type: Date, required: false })
  commentWrittenAt?: Date;

  @Prop({ type: Date, required: false })
  activityWrittenAt?: Date;

  @Prop({ type: Date, required: false })
  screeningAcceptanceWrittenAt?: Date;

  @Prop({ type: Date, required: false })
  completedAt?: Date;

  @Prop({ type: Date, required: false })
  compensatedAt?: Date;
}

export type JobReviewOperationDocument = JobReviewOperation & Document;
export const JobReviewOperationSchema = SchemaFactory.createForClass(JobReviewOperation);

JobReviewOperationSchema.index({ operationId: 1 }, { unique: true });
