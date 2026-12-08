import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Field, ID, ObjectType, registerEnumType } from '@nestjs/graphql';
import mongoose, { Document } from 'mongoose';
import JSON from 'graphql-type-json';
import { CustomerScreeningStatus } from './screening-run.model';

/** A job's effective KYC state, decided by `decideJobKycState` from the customer's newest check. */
export enum JobKycState {
  CURRENT = 'CURRENT',
  NONE = 'NONE',
  IN_PROGRESS = 'IN_PROGRESS',
  NOT_PASSED = 'NOT_PASSED',
  NOT_AVAILABLE = 'NOT_AVAILABLE',
  DETAILS_CHANGED = 'DETAILS_CHANGED',
  EXPIRED = 'EXPIRED'
}
registerEnumType(JobKycState, { name: 'JobKycState' });

/** One Aclid KYC (customer check). A collection of its own, keyed on the owner's email so it carries across jobs. */
@Schema({ collection: 'kyc_checks', timestamps: true, minimize: false })
@ObjectType({ description: "One Aclid KYC (customer check), keyed on the owner's email. jobs:view-all only." })
export class KycCheck {
  @Field(() => ID, { name: 'id' })
  _id: mongoose.Types.ObjectId;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true })
  @Field(() => ID)
  jobId: mongoose.Types.ObjectId | string;

  @Prop({ type: String, required: true })
  @Field(() => String)
  customerEmail: string;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  screenId?: string | null;

  @Prop({ type: String, required: true, enum: CustomerScreeningStatus })
  @Field(() => CustomerScreeningStatus)
  status: CustomerScreeningStatus;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  requesterId?: string | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  verdict?: string | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  decisionStatus?: string | null;

  @Prop({ type: mongoose.Schema.Types.Mixed, default: null })
  @Field(() => JSON, { nullable: true, description: 'review.checks' })
  checks?: unknown;

  @Prop({ type: mongoose.Schema.Types.Mixed, default: null })
  @Field(() => JSON, { nullable: true, description: 'review.counts' })
  counts?: Record<string, unknown> | null;

  @Prop({ type: mongoose.Schema.Types.Mixed, default: null })
  @Field(() => JSON, { nullable: true, description: 'The GET /v2/customers/{requester_id} body' })
  raw?: Record<string, unknown> | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  detail?: string | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true, description: 'Display name of who ran it' })
  triggeredBy?: string | null;

  @Prop({ type: Date, required: true })
  @Field(() => Date)
  startedAt: Date;

  @Prop({ type: Date, default: null })
  @Field(() => Date, { nullable: true })
  completedAt?: Date | null;

  // The customer details the check was run for; not exposed. `detailsFingerprint` is compared with the job's current details.
  @Prop({ type: String, default: '' })
  name: string;

  @Prop({ type: String, default: '' })
  company: string;

  @Prop({ type: String, default: null })
  email: string | null;

  @Prop({ type: String, default: '' })
  detailsFingerprint: string;
}

export type KycCheckDocument = KycCheck & Document;
export const KycCheckSchema = SchemaFactory.createForClass(KycCheck);
// The effective-KYC lookup, and a job's own history.
KycCheckSchema.index({ customerEmail: 1, startedAt: -1 });
KycCheckSchema.index({ jobId: 1, startedAt: -1 });

@ObjectType({ description: "A job's effective KYC: the customer's newest check, from any job" })
export class JobKyc {
  @Field(() => JobKycState)
  state: JobKycState;

  @Field(() => String, { nullable: true })
  message?: string | null;

  @Field(() => KycCheck, { nullable: true })
  check?: KycCheck | null;

  @Field(() => ID, { nullable: true })
  fromJobId?: string | null;

  @Field(() => String, { nullable: true })
  fromJobName?: string | null;
}
