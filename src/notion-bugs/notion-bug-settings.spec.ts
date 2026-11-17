import { readNotionBugSettings } from './notion-bug-settings';
import { CanvasEnv } from './notion-bugs.enums';
import { normalizeNotionId, parseCanvasEnv } from './notion-bug-schema';

describe('readNotionBugSettings', () => {
  const full = { apiToken: 'ntn_x', dataSourceId: 'c5c162fa-443c-832f-90eb-075bbd4108a0', canvasEnv: 'Staging' };

  it('is configured with a token, a data source and a valid env, and defaults the timings', () => {
    expect(readNotionBugSettings(full)).toEqual({
      configured: true,
      missing: [],
      dataSourceId: full.dataSourceId,
      env: CanvasEnv.STAGING,
      listCacheSeconds: 45,
      closedPollMinutes: 5
    });
  });

  it('names every missing or invalid variable and is not configured (R13, D6)', () => {
    const s = readNotionBugSettings({ canvasEnv: 'qa' });
    expect(s.configured).toBe(false);
    expect(s.missing).toEqual(['NOTION_API_TOKEN', 'NOTION_BUG_DATA_SOURCE_ID', 'CANVAS_ENV (Prod or Staging)']);
  });

  it('reads the timings when given and ignores nonsense', () => {
    expect(readNotionBugSettings({ ...full, listCacheSeconds: '10', closedPollMinutes: '2' })).toMatchObject({ listCacheSeconds: 10, closedPollMinutes: 2 });
    expect(readNotionBugSettings({ ...full, listCacheSeconds: 'x', closedPollMinutes: '0' })).toMatchObject({ listCacheSeconds: 45, closedPollMinutes: 5 });
  });
});

describe('schema helpers', () => {
  it('parses CANVAS_ENV loosely', () => {
    expect(parseCanvasEnv('Prod')).toBe(CanvasEnv.PROD);
    expect(parseCanvasEnv(' production ')).toBe(CanvasEnv.PROD);
    expect(parseCanvasEnv('staging')).toBe(CanvasEnv.STAGING);
    expect(parseCanvasEnv('')).toBeNull();
    expect(parseCanvasEnv(undefined)).toBeNull();
  });
  it('normalizes Notion ids with or without dashes', () => {
    expect(normalizeNotionId('C5C162FA-443C-832F-90EB-075BBD4108A0')).toBe('c5c162fa443c832f90eb075bbd4108a0');
  });
});
