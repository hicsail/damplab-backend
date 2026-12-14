import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { NotionApiError } from './notion.client';
import { NotionBugsService } from './notion-bugs.service';
import { readNotionBugSettings } from './notion-bug-settings';
import { BugSeverity } from '../bug-report/bug-report.model';
import { BugType, CanvasEnv } from './notion-bugs.enums';
import { normalizeReportInput } from './report-bug.validation';

const settings = readNotionBugSettings({ apiToken: 't', dataSourceId: 'ds-1', canvasEnv: 'Staging', listCacheSeconds: 45 });
const rt = (s: string): { plain_text: string }[] => [{ plain_text: s }];
const page = (id: string, env: string | null, src: string | null, extra: any = {}): any => ({
  id,
  url: `https://notion.so/${id}`,
  last_edited_time: '2026-11-10T00:00:00Z',
  parent: { type: 'data_source_id', data_source_id: 'ds-1' },
  properties: {
    Name: { type: 'title', title: rt(`Row ${id}`) },
    'Canvas Env': { type: 'select', select: env ? { name: env } : null },
    'Source Bug ID': { type: 'rich_text', rich_text: src ? rt(src) : [] },
    'ClickUp link [Deprecated]': { type: 'url', url: 'https://app.clickup.com/t/1' },
    'Parent item': { type: 'relation', relation: extra.parent ? [{ id: extra.parent }] : [] }
  },
  ...extra.page
});

/** A data-source column as Notion returns it: its type, and that type's config (the options, for a select). */
const col = (type: string, ...options: string[]): any => ({ type, [type]: options.length ? { options: options.map((name) => ({ name })) } : {} });
/**
 * The 🐞 Bug Triage columns at their live types, written out rather than derived from the schema
 * constants, so a wrong constant fails here instead of matching. Status holds A12's nine options in
 * database order. A fresh copy each call, so a spec can delete or retype a column.
 */
const liveProperties = (): Record<string, any> => ({
  Name: col('title'),
  Type: col('select', 'Bug', 'Feature', 'Other'),
  Status: col('status', 'Triaging', 'Needs Clarification', 'Open', 'Queued', 'In Progress', 'In Review', 'Duplicate', 'Canceled', 'Completed'),
  Importance: col('select', 'Blocker', 'Major', 'Minor', 'Cosmetic'),
  Areas: col('multi_select', 'Jobs', 'Invoicing'),
  'Sub-areas': col('multi_select', 'Pricing'),
  Owner: col('people'),
  Reporter: col('rich_text'),
  'Reporter Email': col('email'),
  'Reporter Role': col('select', 'Client'),
  'Research Groups': col('multi_select', 'DAMP'),
  Epic: col('rich_text'),
  'User Story': col('rich_text'),
  'Canvas Env': col('select', 'Prod', 'Staging'),
  'Canvas Ver': col('rich_text'),
  'Canvas Link/URL': col('url'),
  Occurrences: col('number'),
  'Parent item': col('relation'),
  'Sub-items': col('relation'),
  'Source Bug ID': col('rich_text'),
  'Reported on': col('date'),
  'Closed on': col('date'),
  'Started On': col('date'),
  Files: col('files'),
  Workaround: col('checkbox'),
  'ClickUp link [Deprecated]': col('url')
});

function harness(pages: any[] = [page('p-mine', 'Staging', 'r1'), page('p-other', 'Staging', 'r9'), page('p-prod', 'Prod', 'r7')]): { service: NotionBugsService; client: any; reports: any } {
  // Every method runNotionCheck calls is here, so status() reports only what the fixture gets wrong.
  const client: any = {
    queryAll: jest.fn(async () => pages),
    getPage: jest.fn(async (id: string) => pages.find((p) => p.id === id) ?? Promise.reject(new NotionApiError(404, 'object_not_found', 'x'))),
    listBlockChildren: jest.fn(async () => [
      { type: 'heading_2', heading_2: { rich_text: rt('Brief summary') } },
      { type: 'paragraph', paragraph: { rich_text: rt('It breaks') } }
    ]),
    listComments: jest.fn(async () => [{ id: 'c1', created_time: '2026-11-10T00:00:00Z', display_name: { resolved_name: 'Dana' }, rich_text: rt('Looking') }]),
    getDataSource: jest.fn(async () => ({ title: rt('Bug Triage'), properties: liveProperties() })),
    getMe: jest.fn(async () => ({ name: 'Canvas', bot: { workspace_name: 'DAMP Lab', workspace_limits: { max_file_upload_size_in_bytes: 5 * 1024 * 1024 } } })),
    request: jest.fn(async () => ({ results: [] })),
    createPage: jest.fn(async () => ({ id: 'probe1' })),
    createComment: jest.fn(async () => ({ id: 'c-probe' })),
    updatePage: jest.fn(async () => ({}))
  };
  const reports: any = {
    findIdsForReporter: jest.fn(async () => ['r1']),
    summariesByIds: jest.fn(async (ids: string[]) => new Map(ids.filter((i) => i === 'r1' || i === 'r9').map((i) => [i, `summary ${i}`]))),
    findPendingNotion: jest.fn(async () => [])
  };
  return { service: new NotionBugsService(client, settings, reports), client, reports };
}

const client = { sub: 's1', email: 'pat@bu.edu', realm_access: { roles: [] } } as any;
const staff = { sub: 's2', email: 'dana@bu.edu', realm_access: { roles: ['technician'] } } as any;

describe('NotionBugsService reads', () => {
  it('scopes a client to their own rows and hides staff-only links (R4)', async () => {
    const { service } = harness();
    const items = await service.listForUser(client);
    expect(items.map((i) => i.id)).toEqual(['p-mine']);
    expect(items[0]).toMatchObject({ isMine: true, canComment: true, notionUrl: null, clickupUrl: null, summary: 'summary r1', canvasEnv: CanvasEnv.STAGING });
  });

  it('gives staff every row with Notion and ClickUp links, and the comment rule per env', async () => {
    const { service } = harness();
    const items = await service.listForUser(staff);
    expect(items.map((i) => [i.id, i.canComment, i.commentBlockedReason])).toEqual([
      ['p-mine', true, null],
      ['p-other', true, null],
      ['p-prod', false, 'Comment on this from Prod']
    ]);
    expect(items[0]).toMatchObject({ notionUrl: 'https://notion.so/p-mine', clickupUrl: 'https://app.clickup.com/t/1' });
  });

  it('caches the list for NOTION_LIST_CACHE_SECONDS', async () => {
    const { service, client: c } = harness();
    await service.listForUser(staff);
    await service.listForUser(staff);
    expect(c.queryAll).toHaveBeenCalledTimes(1);
    service.invalidateList();
    await service.listForUser(staff);
    expect(c.queryAll).toHaveBeenCalledTimes(2);
  });

  it('answers the same Forbidden for a missing row, a row the caller may not see, and a page from another data source (D8)', async () => {
    const foreign = page('p-foreign', 'Staging', 'r1', { page: { parent: { type: 'data_source_id', data_source_id: 'elsewhere' } } });
    const { service } = harness([page('p-mine', 'Staging', 'r1'), page('p-other', 'Staging', 'r9'), foreign]);
    for (const id of ['nope', 'p-other', 'p-foreign']) {
      await expect(service.detailForUser(id, client)).rejects.toThrow(new ForbiddenException('This item does not exist or you cannot see it.'));
    }
  });

  it('opens a merged parent for its duplicate reporter, read-only (D5)', async () => {
    const { service } = harness([page('p-mine', 'Staging', 'r1', { parent: 'p-parent' }), page('p-parent', 'Staging', 'r9')]);
    const detail = await service.detailForUser('p-parent', client);
    expect(detail.item).toMatchObject({ id: 'p-parent', isMine: false, canComment: false });
  });

  it('gives a merged parent no body, files, comments or summary, and never asks Notion for them (A7)', async () => {
    const { service, client: c } = harness([page('p-mine', 'Staging', 'r1', { parent: 'p-parent' }), page('p-parent', 'Staging', 'r9')]);
    const detail = await service.detailForUser('p-parent', client);
    expect(detail).toMatchObject({ bodyMarkdown: '', details: {}, files: [], comments: [] });
    expect(detail.item).toMatchObject({ mergedParent: true, summary: null, canComment: false });
    expect(c.listBlockChildren).not.toHaveBeenCalled();
    expect(c.listComments).not.toHaveBeenCalled();
  });

  it('lists a merged parent with no summary even when its source report is in this Mongo (A7)', async () => {
    const { service } = harness([page('p-mine', 'Staging', 'r1', { parent: 'p-parent' }), page('p-parent', 'Staging', 'r9')]);
    const items = await service.listForUser(client);
    expect(items.find((i) => i.id === 'p-parent')).toMatchObject({ mergedParent: true, summary: null });
    expect(items.find((i) => i.id === 'p-mine')).toMatchObject({ mergedParent: false, summary: 'summary r1' });
  });

  it('returns the body, parsed details and the live comment thread (R8)', async () => {
    const { service, client: c } = harness();
    const detail = await service.detailForUser('p-mine', client);
    expect(detail.bodyMarkdown).toBe('## Brief summary\n\nIt breaks');
    expect(detail.details).toEqual({ summary: 'It breaks' });
    expect(detail.comments.map((x) => [x.author, x.text])).toEqual([['Dana', 'Looking']]);
    await service.detailForUser('p-mine', client);
    expect(c.listComments).toHaveBeenCalledTimes(2); // never cached
  });

  it('gives the detail the same plain-text summary as the list, so the Apollo cache never flips it (F24)', async () => {
    const { service, client: c, reports } = harness();
    reports.summariesByIds.mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, 'my_file [x]'])));
    const [listed] = await service.listForUser(client);
    c.listBlockChildren.mockResolvedValue([
      { type: 'heading_2', heading_2: { rich_text: rt('Brief summary') } },
      { type: 'paragraph', paragraph: { rich_text: rt('my_file [x]') } }
    ]);
    const mine = await service.detailForUser('p-mine', client);
    expect(mine.item.summary).toBe('my_file [x]');
    expect(mine.item.summary).toBe(listed.summary);
    expect(mine.details.summary).toBe('my\\_file \\[x\\]'); // details stay escaped Markdown

    // a Notion-only row (no report in this Canvas) is unescaped, never returned with backslashes
    const prod = await service.detailForUser('p-prod', staff);
    expect(prod.item.summary).toBe('my_file [x]');
  });

  it('serves form options live, or the defaults when Notion is not configured (R13)', async () => {
    const { service } = harness();
    await expect(service.formOptions()).resolves.toEqual({
      areas: ['Jobs', 'Invoicing'],
      subAreas: ['Pricing'],
      researchGroups: ['DAMP'],
      maxUploadBytes: 5 * 1024 * 1024,
      canvasEnv: CanvasEnv.STAGING
    });
    const off = new NotionBugsService({} as any, readNotionBugSettings({}), {} as any);
    const opts = await off.formOptions();
    expect(opts.areas).toContain('Invoicing');
    expect(opts.maxUploadBytes).toBe(20 * 1024 * 1024);
    expect(opts.canvasEnv).toBeNull();
    await expect(off.listForUser(staff)).resolves.toEqual([]);
  });
});

describe('NotionBugsService when Notion is unreachable (F14)', () => {
  const down = (): NotionApiError => new NotionApiError(0, 'network', 'Could not reach Notion: boom');

  it('serves the built-in defaults, flagged, when there is no cache at all', async () => {
    const { service, client: c } = harness();
    c.getDataSource.mockRejectedValue(down());
    const schema = await service.schemaInfo();
    expect(schema.fromDefaults).toBe(true);
    expect(schema.areas).toContain('Invoicing');
    const opts = await service.formOptions();
    expect(opts.areas).toContain('Invoicing');
    expect(opts.canvasEnv).toBe(CanvasEnv.STAGING);
  });

  it('serves the stale cache, not the defaults, when the cache has expired', async () => {
    const { service, client: c } = harness();
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now');
    spy.mockReturnValue(now);
    await expect(service.schemaInfo()).resolves.toMatchObject({ areas: ['Jobs', 'Invoicing'] });
    spy.mockReturnValue(now + 6 * 60 * 1000);
    c.getDataSource.mockRejectedValue(down());
    const stale = await service.schemaInfo();
    spy.mockRestore();
    expect(stale.areas).toEqual(['Jobs', 'Invoicing']);
    expect(stale.fromDefaults).toBeUndefined();
    expect(c.getDataSource).toHaveBeenCalledTimes(2);
  });

  it('tries Notion again on the next call instead of caching the defaults', async () => {
    const { service, client: c } = harness();
    c.getDataSource.mockRejectedValueOnce(down());
    await expect(service.schemaInfo()).resolves.toMatchObject({ fromDefaults: true });
    await expect(service.schemaInfo()).resolves.toMatchObject({ areas: ['Jobs', 'Invoicing'] });
  });
});

describe('NotionBugsService when the database has no Areas options (F47)', () => {
  const withoutAreas = (): ReturnType<typeof harness> => {
    const h = harness();
    h.client.getDataSource.mockResolvedValue({ title: [{ plain_text: 'Bugs' }], properties: { ...liveProperties(), Areas: undefined } });
    return h;
  };

  it('serves the built-in defaults, flagged, so a report is still accepted', async () => {
    const { service } = withoutAreas();
    const schema = await service.schemaInfo();
    expect(schema.fromDefaults).toBe(true);
    expect(schema.areas).toContain('Invoicing');
    const normalized = normalizeReportInput({ type: BugType.BUG, name: 'n', importance: BugSeverity.MINOR, areas: ['Invoicing'], details: { summary: 's' } } as any, {
      ...schema,
      lenient: !!schema.fromDefaults
    });
    expect(normalized.areas).toEqual(['Invoicing']);
  });

  it('does not cache the defaults as the live schema', async () => {
    const { service, client: c } = withoutAreas();
    await service.schemaInfo();
    await service.schemaInfo();
    expect(c.getDataSource).toHaveBeenCalledTimes(2);
  });
});

describe('NotionBugsService error handling for non-staff (F5)', () => {
  it('answers a Notion 403 like a missing row (D8)', async () => {
    const { service, client: c } = harness();
    c.getPage.mockRejectedValue(new NotionApiError(403, 'restricted_resource', 'Insufficient permissions for this resource'));
    await expect(service.detailForUser('p-x', client)).rejects.toThrow(new ForbiddenException('This item does not exist or you cannot see it.'));
  });

  it('gives a client a generic message, not the raw Notion text, and keeps the raw text for staff', async () => {
    const { service, client: c } = harness();
    c.queryAll.mockRejectedValue(new NotionApiError(500, 'internal', 'secret database id ds-1 is unhappy'));
    const err = await service.listForUser(client).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(String(err.message)).not.toMatch(/secret|ds-1/);
    await expect(service.listForUser(staff)).rejects.toThrow(/secret database id/);
  });

  it('gives a client a generic message when the body or comments cannot be read', async () => {
    const { service, client: c } = harness();
    c.listComments.mockRejectedValue(new NotionApiError(500, 'internal', 'secret detail'));
    const err = await service.detailForUser('p-mine', client).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(String(err.message)).not.toMatch(/secret/);
  });
});

describe('NotionBugsService.status (F21)', () => {
  it('caches the read-only check for about a minute and never caches the write probe', async () => {
    const { service, client: c } = harness();
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now');
    spy.mockReturnValue(now);
    await service.status(false);
    const calls = c.getMe.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    spy.mockReturnValue(now + 30_000);
    await service.status(false);
    expect(c.getMe.mock.calls.length).toBe(calls);
    spy.mockReturnValue(now + 61_000);
    await service.status(false);
    expect(c.getMe.mock.calls.length).toBeGreaterThan(calls);
    const before = c.getMe.mock.calls.length;
    await service.status(true).catch(() => undefined);
    await service.status(true).catch(() => undefined);
    spy.mockRestore();
    expect(c.getMe.mock.calls.length).toBeGreaterThan(before + 1);
  });
});

describe('NotionBugsService.status error line (F38)', () => {
  it('leaves error null when the only failures are a missing column and status mismatches; they travel in their arrays', async () => {
    const { service, client: c } = harness();
    const properties = liveProperties();
    delete properties.Workaround;
    properties.Status = col('status', 'Triaging', 'Needs Clarification', 'Open', 'Queued', 'In Progress', 'In Review', 'Canceled', 'Completed', 'On hold');
    c.getDataSource.mockResolvedValue({ title: rt('Bug Triage'), properties });
    const out = await service.status(false);
    expect(out.canRead).toBe(true);
    expect(out.missingProperties).toEqual(['Workaround']);
    expect(out.statusMismatches).toHaveLength(2); // no "Duplicate", an unknown "On hold"; notion-check.spec pins the wording
    expect(out.error).toBeNull();
  });
  it('still reports an unrelated failure in error: a revoked token', async () => {
    const { service, client: c } = harness();
    c.getMe.mockRejectedValue(new NotionApiError(401, 'unauthorized', 'API token is invalid.'));
    const out = await service.status(false);
    expect(out.error).toContain('(401)');
  });
});
