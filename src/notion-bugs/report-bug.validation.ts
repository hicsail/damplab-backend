import { BadRequestException } from '@nestjs/common';
import { BugSeverity } from '../bug-report/bug-report.model';
import { BugType } from './notion-bugs.enums';
import { DETAIL_ORDER, DetailKey, ReportableBugType } from './notion-bug-schema';

export interface ReportBugInputLike {
  type: BugType;
  name: string;
  importance: BugSeverity;
  areas: string[];
  subAreas?: string[] | null;
  details: {
    summary: string;
    stepsToReproduce?: string | null;
    expected?: string | null;
    actual?: string | null;
    proposedIdea?: string | null;
    workaround?: string | null;
    otherNotes?: string | null;
  };
  hasWorkaround?: boolean | null;
  canvasUrl?: string | null;
  canvasVersion?: string | null;
  userAgent?: string | null;
}
export interface NormalizedReport {
  type: BugType;
  name: string;
  importance: BugSeverity;
  areas: string[];
  subAreas: string[];
  details: Partial<Record<DetailKey, string>> & { summary: string };
  /** Bug only; a Feature never carries it. */
  hasWorkaround?: boolean;
  canvasUrl: string | null;
  canvasVersion: string | null;
  userAgent: string | null;
}

const DETAIL_MAX = 10000;
/** Notion's limit for a URL property. */
const CANVAS_URL_MAX = 2000;
const bad = (message: string): never => {
  throw new BadRequestException(message);
};

/**
 * The server-side twin of the report form (R2). Options are the live Notion ones, or the defaults (R13).
 * `lenient` is for when Notion could not be read and the options are only built-in guesses (F14): any
 * non-empty area and sub-area is accepted, so an outage never refuses a report.
 */
export function normalizeReportInput(input: ReportBugInputLike, options: { areas: readonly string[]; subAreas: readonly string[]; lenient?: boolean }): NormalizedReport {
  if (input.type !== BugType.BUG && input.type !== BugType.FEATURE) bad('Type must be Bug or Feature.');
  const type = input.type as ReportableBugType;
  if (!Object.values(BugSeverity).includes(input.importance)) bad('Importance is required.');
  const name = String(input.name ?? '').trim();
  if (!name) bad('Name is required.');
  if (name.length > 120) bad('Name must be 120 characters or fewer.');
  const areas = Array.from(new Set((input.areas ?? []).map((a) => String(a).trim()).filter(Boolean)));
  if (!areas.length) bad('Pick at least one area.');
  if (!options.lenient) for (const a of areas) if (!options.areas.includes(a)) bad(`Unknown area: ${a}.`);
  const subAreas = Array.from(new Set((input.subAreas ?? []).map((s) => String(s).trim()).filter(Boolean)));
  if (!options.lenient) for (const s of subAreas) if (!options.subAreas.includes(s)) bad(`Unknown sub-area: ${s}.`);

  const details: Partial<Record<DetailKey, string>> = {};
  for (const key of DETAIL_ORDER[type]) {
    // A11 (F50): the Workaround text only travels with the ticked box, so an unticked one is dropped before its length is checked.
    if (key === 'workaround' && !input.hasWorkaround) continue;
    const v = String((input.details as any)?.[key] ?? '').trim();
    if (v.length > DETAIL_MAX) bad('Each details field is limited to 10,000 characters.');
    if (v) details[key] = v;
  }
  if (!details.summary) bad('Brief summary is required.');

  const canvasUrl: string | null = String(input.canvasUrl ?? '').trim() || null;
  if (canvasUrl && canvasUrl.length > CANVAS_URL_MAX) bad(`Canvas Link/URL must be ${CANVAS_URL_MAX} characters or fewer.`);
  if (canvasUrl) {
    try {
      const u = new URL(canvasUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    } catch {
      bad('Canvas Link/URL must be a web address.');
    }
  }
  return {
    type: input.type,
    name,
    importance: input.importance,
    areas,
    subAreas,
    details: details as NormalizedReport['details'],
    ...(input.type === BugType.BUG ? { hasWorkaround: !!input.hasWorkaround } : {}),
    canvasUrl,
    canvasVersion:
      String(input.canvasVersion ?? '')
        .trim()
        .slice(0, 64) || null,
    userAgent:
      String(input.userAgent ?? '')
        .trim()
        .slice(0, 500) || null
  };
}
