import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Field, ID, ObjectType } from '@nestjs/graphql';
import mongoose, { Document } from 'mongoose';

/**
 * The text of one sequence a Screen sent, normalized as sent. One document per sequence, in a
 * collection of its own: the run itself keeps only metadata (a list of runs is read on every
 * card), and a failure to keep the text must never touch the run. Read only through
 * `screeningRunSequences`, which is `jobs:view-all` only.
 */
@Schema({ collection: 'screening_run_sequences', timestamps: true })
@ObjectType({ description: 'The text of one sequence a screening run sent to the providers. jobs:view-all only.' })
export class ScreeningRunSequenceText {
  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'ScreeningRun', required: true })
  @Field(() => ID)
  runId: mongoose.Types.ObjectId | string;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true })
  jobId: mongoose.Types.ObjectId | string;

  @Prop({ type: String, required: true })
  @Field(() => String, { description: 'Slice name sent to the provider; matches ScreeningRunSequence.name' })
  name: string;

  @Prop({ type: String, required: true })
  @Field(() => String, { description: 'The normalized sequence, exactly as sent' })
  sequence: string;

  /** Index in the run's sequence list, so reads keep the screened order. */
  @Prop({ type: Number, required: true, default: 0 })
  position: number;
}

export type ScreeningRunSequenceTextDocument = ScreeningRunSequenceText & Document;
export const ScreeningRunSequenceTextSchema = SchemaFactory.createForClass(ScreeningRunSequenceText);
ScreeningRunSequenceTextSchema.index({ runId: 1 });
