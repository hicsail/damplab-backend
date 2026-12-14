import { Field, Float, ID, InputType, Int, ObjectType } from '@nestjs/graphql';
import { BugSeverity } from '../bug-report/bug-report.model';
import { BugStatus, BugType, CanvasEnv } from './notion-bugs.enums';

@ObjectType({ description: 'A Notion person (an Owner)' })
export class BugPerson {
  @Field(() => ID) id: string;
  @Field() name: string;
}

@ObjectType({ description: 'A file held by Notion. The URL expires; fetch again rather than storing it.' })
export class BugFile {
  @Field() name: string;
  @Field() url: string;
  @Field(() => Date, { nullable: true }) expiresAt?: Date | null;
}

@ObjectType()
export class BugComment {
  @Field(() => ID) id: string;
  @Field() author: string;
  @Field() text: string;
  @Field() createdAt: Date;
  @Field(() => [BugFile]) files: BugFile[];
}

@ObjectType({ description: 'The Details sections Canvas wrote into the page body' })
export class BugDetails {
  @Field(() => String, { nullable: true }) summary?: string | null;
  @Field(() => String, { nullable: true }) stepsToReproduce?: string | null;
  @Field(() => String, { nullable: true }) expected?: string | null;
  @Field(() => String, { nullable: true }) actual?: string | null;
  @Field(() => String, { nullable: true }) workaround?: string | null;
  @Field(() => String, { nullable: true }) proposedIdea?: string | null;
  @Field(() => String, { nullable: true }) otherNotes?: string | null;
}

@ObjectType({ description: 'One row of the Notion Bug Triage database, as the caller may see it' })
export class BugItem {
  @Field(() => ID, { description: 'Notion page id' }) id: string;
  @Field() name: string;
  @Field(() => BugType, { nullable: true }) type?: BugType | null;
  @Field(() => BugStatus) status: BugStatus;
  @Field(() => BugSeverity, { nullable: true, description: 'The Importance column' }) importance?: BugSeverity | null;
  @Field(() => [String]) areas: string[];
  @Field(() => [String]) subAreas: string[];
  @Field(() => [BugPerson]) owners: BugPerson[];
  @Field(() => String, { nullable: true }) reporterName?: string | null;
  @Field(() => String, { nullable: true }) reporterRole?: string | null;
  @Field(() => [String]) researchGroups: string[];
  @Field(() => String, { nullable: true }) epic?: string | null;
  @Field(() => String, { nullable: true }) userStory?: string | null;
  @Field(() => CanvasEnv, { nullable: true }) canvasEnv?: CanvasEnv | null;
  @Field(() => String, { nullable: true }) canvasVersion?: string | null;
  @Field(() => String, { nullable: true }) canvasUrl?: string | null;
  @Field(() => Int) occurrences: number;
  @Field(() => ID, { nullable: true }) parentId?: string | null;
  @Field(() => [ID]) subItemIds: string[];
  @Field(() => ID, { nullable: true }) sourceBugId?: string | null;
  @Field(() => Date, { nullable: true }) reportedOn?: Date | null;
  @Field(() => Boolean, { nullable: true, description: 'The Workaround checkbox; null for a Feature or when withheld' }) hasWorkaround?: boolean | null;
  @Field(() => Date, { nullable: true }) closedOn?: Date | null;
  @Field() updatedAt: Date;
  @Field(() => String, { nullable: true, description: 'Staff only' }) notionUrl?: string | null;
  @Field(() => String, { nullable: true, description: 'Staff only, migrated rows' }) clickupUrl?: string | null;
  @Field() isMine: boolean;
  @Field({ description: 'True when the caller sees this row only because their own report was merged into it; everything but name, status and occurrences is withheld.' }) mergedParent: boolean;
  @Field() canComment: boolean;
  @Field(() => String, { nullable: true }) commentBlockedReason?: string | null;
  @Field(() => String, { nullable: true, description: 'Brief summary when this Canvas holds the report (D3)' }) summary?: string | null;
}

@ObjectType()
export class BugItemDetail {
  @Field(() => BugItem) item: BugItem;
  @Field() bodyMarkdown: string;
  @Field(() => BugDetails) details: BugDetails;
  @Field(() => [BugFile]) files: BugFile[];
  @Field(() => [BugComment]) comments: BugComment[];
}

@ObjectType()
export class BugTrackerStatus {
  @Field() configured: boolean;
  @Field() reachable: boolean;
  @Field(() => String, { nullable: true }) botName?: string | null;
  @Field(() => String, { nullable: true }) dataSourceTitle?: string | null;
  @Field() canRead: boolean;
  @Field({ description: 'False unless the write test ran (probeWrites) and succeeded' }) canInsert: boolean;
  @Field({ description: 'False unless the write test ran (probeWrites) and succeeded' }) canComment: boolean;
  @Field(() => Float, { nullable: true }) maxUploadBytes?: number | null;
  @Field(() => [String]) missingProperties: string[];
  @Field(() => [String], { description: 'Where the database Status options and Canvas statuses disagree, one plain line each' }) statusMismatches: string[];
  @Field(() => String, { nullable: true }) error?: string | null;
}

@ObjectType()
export class BugFormOptions {
  @Field(() => [String]) areas: string[];
  @Field(() => [String]) subAreas: string[];
  @Field(() => [String]) researchGroups: string[];
  @Field(() => Float) maxUploadBytes: number;
  @Field(() => CanvasEnv, { nullable: true, description: "This Canvas's env (D10)" }) canvasEnv?: CanvasEnv | null;
}

@InputType()
export class BugDetailsInput {
  @Field() summary: string;
  @Field(() => String, { nullable: true }) stepsToReproduce?: string | null;
  @Field(() => String, { nullable: true }) expected?: string | null;
  @Field(() => String, { nullable: true }) actual?: string | null;
  @Field(() => String, { nullable: true }) workaround?: string | null;
  @Field(() => String, { nullable: true }) proposedIdea?: string | null;
  @Field(() => String, { nullable: true }) otherNotes?: string | null;
}

@InputType()
export class ReportBugInput {
  @Field(() => BugType) type: BugType;
  @Field() name: string;
  @Field(() => BugSeverity) importance: BugSeverity;
  @Field(() => Boolean, { nullable: true, description: 'Bug only: the Workaround checkbox. A Feature never stores it.' }) hasWorkaround?: boolean | null;
  @Field(() => [String]) areas: string[];
  @Field(() => [String], { nullable: true }) subAreas?: string[] | null;
  @Field(() => BugDetailsInput) details: BugDetailsInput;
  @Field(() => String, { nullable: true }) canvasUrl?: string | null;
  @Field(() => String, { nullable: true }) canvasVersion?: string | null;
  @Field(() => String, { nullable: true }) userAgent?: string | null;
}
