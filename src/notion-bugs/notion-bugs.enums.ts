import { registerEnumType } from '@nestjs/graphql';

/** Notion `Status` options, in database order (the board's column order). */
export enum BugStatus {
  OPEN = 'OPEN',
  ON_HOLD = 'ON_HOLD',
  IN_PROGRESS = 'IN_PROGRESS',
  BLOCKED = 'BLOCKED',
  REVIEW = 'REVIEW',
  CLOSED = 'CLOSED'
}
export enum BugType {
  BUG = 'BUG',
  FEATURE = 'FEATURE'
}
/** Which Canvas a Notion row came from. Prod and staging share one database. */
export enum CanvasEnv {
  PROD = 'PROD',
  STAGING = 'STAGING'
}

registerEnumType(BugStatus, { name: 'BugStatus' });
registerEnumType(BugType, { name: 'BugType' });
registerEnumType(CanvasEnv, { name: 'CanvasEnv' });
