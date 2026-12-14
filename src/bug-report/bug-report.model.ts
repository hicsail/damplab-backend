import { Schema, Prop, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { Field, ObjectType, ID, registerEnumType } from '@nestjs/graphql';
import { BugType } from '../notion-bugs/notion-bugs.enums';

export enum BugSeverity {
  BLOCKER = 'BLOCKER',
  MAJOR = 'MAJOR',
  MINOR = 'MINOR',
  COSMETIC = 'COSMETIC'
}
registerEnumType(BugSeverity, { name: 'BugSeverity' });

@ObjectType({ description: 'File attached to a bug report (e.g. screenshot)' })
export class BugAttachment {
  @Field({ description: 'Original filename of the uploaded file', nullable: true })
  filename?: string;

  @Field({ description: 'S3 object key where the file is stored' })
  key: string;

  @Field({ description: 'MIME type of the uploaded file' })
  contentType: string;

  @Field({ description: 'Size of the file in bytes' })
  size: number;

  @Field({ description: 'When this attachment was recorded', nullable: true })
  uploadedAt?: Date;

  @Field({ description: 'Temporary URL to download this attachment', nullable: true })
  url?: string;
}

@Schema()
@ObjectType({ description: 'User-submitted bug report for the DAMPLab UI' })
export class BugReport {
  @Field(() => ID, { name: 'id' })
  _id: string;

  @Prop({ required: true })
  @Field({ description: 'Free-form description of the bug as reported by the user' })
  description: string;

  @Prop({ required: false, type: String, enum: Object.values(BugType) })
  @Field(() => BugType, { nullable: true, description: 'Bug or Feature' })
  type?: BugType;

  @Prop({ required: false })
  @Field(() => String, { nullable: true, description: 'Short name; the Notion row title' })
  name?: string;

  @Prop({ type: [String], default: undefined })
  @Field(() => [String], { nullable: true })
  subAreas?: string[];

  @Prop({ required: false })
  @Field(() => Boolean, { nullable: true, description: 'Bug only: whether the reporter knows a workaround' })
  hasWorkaround?: boolean;

  @Prop({ required: false })
  @Field(() => String, { nullable: true })
  workaround?: string;

  @Prop({ required: false })
  @Field(() => String, { nullable: true })
  proposedIdea?: string;

  @Prop({ required: false })
  @Field(() => String, { nullable: true })
  otherNotes?: string;

  @Prop({ required: false })
  @Field(() => String, { nullable: true, description: 'The Canvas page the report was filed from' })
  canvasUrl?: string;

  @Prop({ required: false })
  @Field(() => String, { nullable: true, description: 'VITE_APP_VERSION of the build it was filed from' })
  canvasVersion?: string;

  @Prop({ required: false })
  userAgent?: string;

  @Prop({ required: false, index: true })
  reporterSub?: string;

  /** Reporter Role label at intake (D2): Administrator / Technician / Equipment User / Client. */
  @Prop({ required: false })
  reporterRole?: string;

  @Prop({ type: String, required: false, index: true, default: null })
  @Field(() => String, { nullable: true, description: 'Notion page id once the row exists' })
  notionPageId?: string | null;

  /** Held while a Notion insert for this report is in flight; stops two inserts making two rows. Not in GraphQL. */
  @Prop({ type: Date, required: false, default: null })
  notionClaimedAt?: Date | null;

  /** S3 keys of attachments that failed to copy into the row's Files; staff Retry re-pushes them (F46). */
  @Prop({ type: [String], default: undefined })
  @Field(() => [String], { nullable: true, description: 'Staff: attachment keys that were not copied to Notion yet' })
  notionFilesPending?: string[];

  /** Set when BUG_RESOLVED was sent; a report is notified at most once (R10). */
  @Prop({ type: Date, required: false, default: null })
  closedNotifiedAt?: Date | null;

  @Prop({ required: false, type: String, enum: Object.values(BugSeverity) })
  @Field(() => BugSeverity, { description: 'Reported severity of the bug', nullable: true })
  severity?: BugSeverity;

  /** Legacy single area; documents filed before multi-select Area still hold it. Read through reportAreas. */
  @Prop({ required: false })
  @Field({ description: 'Page or feature the bug is on (e.g. "SOW generator")', nullable: true })
  area?: string;

  @Prop({ type: [String], default: undefined })
  @Field(() => [String], { nullable: true, description: 'Areas of the product the report is about' })
  areas?: string[];

  @Prop({ required: false })
  @Field({ description: 'Numbered steps to reproduce', nullable: true })
  stepsToReproduce?: string;

  @Prop({ required: false })
  @Field({ description: 'What the reporter expected to happen', nullable: true })
  expected?: string;

  @Prop({ required: false })
  @Field({ description: 'What actually happened', nullable: true })
  actual?: string;

  @Prop({ required: false, index: true })
  @Field({ description: 'Optional session/campaign tag (e.g. "testathon") for filtering', nullable: true })
  tag?: string;

  @Prop({ required: false })
  @Field({ description: 'Name of the user who reported the bug (if available)', nullable: true })
  reporterName?: string;

  @Prop({ required: false })
  @Field({ description: 'Email of the user who reported the bug (if available)', nullable: true })
  reporterEmail?: string;

  @Prop({ default: new Date() })
  @Field({ description: 'When this bug report was created' })
  createdAt: Date;

  @Prop({
    type: [
      {
        filename: String,
        key: String,
        contentType: String,
        size: Number,
        uploadedAt: Date
      }
    ],
    default: []
  })
  @Field(() => [BugAttachment], {
    description: 'Optional screenshots or files attached to this bug report',
    nullable: 'itemsAndList'
  })
  attachments?: BugAttachment[];
}

export type BugReportDocument = BugReport & Document;
export const BugReportSchema = SchemaFactory.createForClass(BugReport);
