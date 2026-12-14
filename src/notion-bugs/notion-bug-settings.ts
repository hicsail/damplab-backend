import { CanvasEnv } from './notion-bugs.enums';
import { parseCanvasEnv } from './notion-bug-schema';

export const NOTION_BUG_SETTINGS = 'NOTION_BUG_SETTINGS';

export interface NotionBugSettingsSource {
  apiToken?: string | null;
  dataSourceId?: string | null;
  canvasEnv?: string | null;
  listCacheSeconds?: string | number | null;
  closedPollMinutes?: string | number | null;
}

export interface NotionBugSettings {
  /** All three of token, data source and a valid CANVAS_ENV are present (D6). */
  configured: boolean;
  /** Env var names that are missing or invalid, for notion:check and bugTrackerStatus. */
  missing: string[];
  dataSourceId: string | null;
  env: CanvasEnv | null;
  listCacheSeconds: number;
  closedPollMinutes: number;
}

const positive = (raw: unknown, fallback: number, allowZero: boolean): number => {
  const n = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n)) return fallback;
  return n > 0 || (allowZero && n === 0) ? n : fallback;
};

export function readNotionBugSettings(src: NotionBugSettingsSource): NotionBugSettings {
  const token = String(src.apiToken ?? '').trim();
  const dataSourceId = String(src.dataSourceId ?? '').trim();
  const env = parseCanvasEnv(src.canvasEnv);
  const missing: string[] = [];
  if (!token) missing.push('NOTION_API_TOKEN');
  if (!dataSourceId) missing.push('NOTION_BUG_DATA_SOURCE_ID');
  if (!env) missing.push('CANVAS_ENV (Prod or Staging)');
  return {
    configured: missing.length === 0,
    missing,
    dataSourceId: dataSourceId || null,
    env,
    listCacheSeconds: positive(src.listCacheSeconds, 45, true),
    closedPollMinutes: positive(src.closedPollMinutes, 5, false)
  };
}
