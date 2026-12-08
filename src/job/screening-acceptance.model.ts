import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Field, ID, Int, ObjectType } from '@nestjs/graphql';
import mongoose, { Document } from 'mongoose';
import { HomologyScreeningStatus } from './job.model';
import { JobKycState } from './kyc-check.model';
import { CustomerScreeningStatus, JobAcceptanceScreeningState, ScreeningRunTrigger } from './screening-run.model';

/**
 * The Screen half of an acceptance record: the run the gate read, copied. Refresh results updates
 * runs in place, so the record keeps values, not only the run's id.
 */
@Schema({ _id: false })
@ObjectType({ description: 'The Screen run a job was accepted on, as it read at that moment' })
export class ScreeningAcceptanceScreen {
  @Prop({ type: String, required: true })
  @Field(() => ID)
  runId: string;

  @Prop({ type: String, required: true, enum: HomologyScreeningStatus })
  @Field(() => HomologyScreeningStatus)
  status: HomologyScreeningStatus;

  @Prop({ type: String, required: true, enum: ScreeningRunTrigger })
  @Field(() => ScreeningRunTrigger)
  trigger: ScreeningRunTrigger;

  @Prop({ type: Date, required: true })
  @Field(() => Date)
  startedAt: Date;

  @Prop({ type: Date, default: null })
  @Field(() => Date, { nullable: true })
  completedAt?: Date | null;

  @Prop({ type: Number, required: true, default: 0 })
  @Field(() => Int)
  sequenceCount: number;

  /**
   * How many `unscreenedNotes` the run had. A zero-sequence run with notes blocked, so it is not
   * "Nothing to screen". Records written before this field read 0.
   */
  @Prop({ type: Number, required: true, default: 0 })
  @Field(() => Int, { description: 'How many unscreened notes the run had; a zero-sequence run with any blocked' })
  unscreenedNoteCount: number;

  /**
   * The run's Aclid leg status. A run that reads unavailable while Aclid is still screening is In
   * progress, not Unavailable. Null when the run had no Aclid leg, and on records written before this field.
   */
  @Prop({ type: String, enum: HomologyScreeningStatus, default: null })
  @Field(() => HomologyScreeningStatus, { nullable: true, description: "The run's Aclid leg status; null when it had none" })
  aclidHomologyStatus?: HomologyScreeningStatus | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true, description: 'Display name of who ran it; null for submission' })
  triggeredBy?: string | null;
}
export const ScreeningAcceptanceScreenSchema = SchemaFactory.createForClass(ScreeningAcceptanceScreen);

/** The KYC half: the effective check the gate read, with the details it covered, copied. */
@Schema({ _id: false })
@ObjectType({ description: 'The KYC check a job was accepted on, as it read at that moment' })
export class ScreeningAcceptanceKyc {
  @Prop({ type: String, required: true })
  @Field(() => ID)
  checkId: string;

  @Prop({ type: String, required: true, enum: JobKycState })
  @Field(() => JobKycState)
  state: JobKycState;

  @Prop({ type: String, required: true, enum: CustomerScreeningStatus })
  @Field(() => CustomerScreeningStatus)
  status: CustomerScreeningStatus;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  verdict?: string | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  decisionStatus?: string | null;

  @Prop({ type: Date, required: true })
  @Field(() => Date)
  startedAt: Date;

  @Prop({ type: Date, default: null })
  @Field(() => Date, { nullable: true })
  completedAt?: Date | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true, description: 'Display name of who ran it' })
  triggeredBy?: string | null;

  @Prop({ type: String, default: null })
  @Field(() => ID, { nullable: true, description: 'The job the check was run from, when that is not the accepted job' })
  fromJobId?: string | null;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  fromJobName?: string | null;

  @Prop({ type: String, default: '' })
  @Field(() => String, { description: 'The customer name the check covered' })
  name: string;

  @Prop({ type: String, default: '' })
  @Field(() => String, { description: 'The institute the check covered' })
  company: string;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true, description: 'The email the check covered' })
  email?: string | null;
}
export const ScreeningAcceptanceKycSchema = SchemaFactory.createForClass(ScreeningAcceptanceKyc);

/**
 * What a job was accepted on, frozen at acceptance. Written once per acceptance from SUBMITTED or
 * CHANGES_REQUESTED (the gated transitions), override or not. A collection of its own so Refresh
 * results, which updates runs and checks in place, never rewrites it. `jobs:view-all` only.
 */
@Schema({ collection: 'screening_acceptances', timestamps: true, minimize: false })
@ObjectType({ description: 'The screening and KYC a job was accepted on, frozen at acceptance. jobs:view-all only.' })
export class ScreeningAcceptance {
  @Field(() => ID, { name: 'id' })
  _id: mongoose.Types.ObjectId;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true })
  @Field(() => ID)
  jobId: mongoose.Types.ObjectId | string;

  @Prop({ type: String, required: true })
  @Field(() => String, { description: 'The review operation that accepted the job' })
  operationId: string;

  @Prop({ type: Date, required: true })
  @Field(() => Date)
  acceptedAt: Date;

  @Prop({ type: String, required: true })
  @Field(() => String)
  acceptedByName: string;

  @Prop({ type: Number, default: null })
  @Field(() => Int, { nullable: true })
  acceptedJobVersionNumber?: number | null;

  @Prop({ type: Boolean, required: true, default: false })
  @Field(() => Boolean, { description: 'Accepted through Override screening and accept anyway' })
  overridden: boolean;

  @Prop({ type: String, required: true, enum: JobAcceptanceScreeningState })
  @Field(() => JobAcceptanceScreeningState, { description: 'What the gate read at that moment' })
  gateState: JobAcceptanceScreeningState;

  @Prop({ type: String, default: null })
  @Field(() => String, { nullable: true })
  gateMessage?: string | null;

  @Prop({ type: ScreeningAcceptanceScreenSchema, default: null })
  @Field(() => ScreeningAcceptanceScreen, { nullable: true, description: 'Null when the job had no Screen run' })
  screen?: ScreeningAcceptanceScreen | null;

  @Prop({ type: ScreeningAcceptanceKycSchema, default: null })
  @Field(() => ScreeningAcceptanceKyc, { nullable: true, description: 'Null when the customer had no KYC check' })
  kyc?: ScreeningAcceptanceKyc | null;
}

export type ScreeningAcceptanceDocument = ScreeningAcceptance & Document;
export const ScreeningAcceptanceSchema = SchemaFactory.createForClass(ScreeningAcceptance);
ScreeningAcceptanceSchema.index({ operationId: 1 }, { unique: true });
ScreeningAcceptanceSchema.index({ jobId: 1, acceptedAt: -1 });
