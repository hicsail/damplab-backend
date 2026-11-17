import { ForbiddenException } from '@nestjs/common';
import { NotionApiError } from './notion.client';
import { NotionBugsService } from './notion-bugs.service';
import { readNotionBugSettings } from './notion-bug-settings';
import { CanvasEnv } from './notion-bugs.enums';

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

function harness(pages: any[] = [page('p-mine', 'Staging', 'r1'), page('p-other', 'Staging', 'r9'), page('p-prod', 'Prod', 'r7')]): { service: NotionBugsService; client: any; reports: any } {
  const client: any = {
    queryAll: jest.fn(async () => pages),
    getPage: jest.fn(async (id: string) => pages.find((p) => p.id === id) ?? Promise.reject(new NotionApiError(404, 'object_not_found', 'x'))),
    listBlockChildren: jest.fn(async () => [
      { type: 'heading_2', heading_2: { rich_text: rt('Brief summary') } },
      { type: 'paragraph', paragraph: { rich_text: rt('It breaks') } }
    ]),
    listComments: jest.fn(async () => [{ id: 'c1', created_time: '2026-11-10T00:00:00Z', display_name: { resolved_name: 'Dana' }, rich_text: rt('Looking') }]),
    getDataSource: jest.fn(async () => ({
      title: rt('Bug Triage'),
      properties: {
        Area: { type: 'select', select: { options: [{ name: 'Jobs' }, { name: 'Invoicing' }] } },
        'Sub-area': { type: 'multi_select', multi_select: { options: [{ name: 'Pricing' }] } },
        'Research Group': { type: 'multi_select', multi_select: { options: [{ name: 'DAMP' }] } },
        Occurrences: { type: 'number', number: {} }
      }
    })),
    getMe: jest.fn(async () => ({ bot: { workspace_limits: { max_file_upload_size_in_bytes: 5 * 1024 * 1024 } } }))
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

  it('returns the body, parsed details and the live comment thread (R8)', async () => {
    const { service, client: c } = harness();
    const detail = await service.detailForUser('p-mine', client);
    expect(detail.bodyMarkdown).toBe('## Brief summary\n\nIt breaks');
    expect(detail.details).toEqual({ summary: 'It breaks' });
    expect(detail.comments.map((x) => [x.author, x.text])).toEqual([['Dana', 'Looking']]);
    await service.detailForUser('p-mine', client);
    expect(c.listComments).toHaveBeenCalledTimes(2); // never cached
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
