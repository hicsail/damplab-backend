import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { BugSeverity } from '../bug-report/bug-report.model';
import { NotionBugWriterService } from './notion-bug-writer.service';
import { readNotionBugSettings } from './notion-bug-settings';
import { BugType, CanvasEnv } from './notion-bugs.enums';
import { pageToRow } from './notion-bug.mapper';
import { NotionApiError } from './notion.client';
import { NotionBugsService } from './notion-bugs.service';

const settings = readNotionBugSettings({ apiToken: 't', dataSourceId: 'ds-1', canvasEnv: 'Prod' });
const reporter = { sub: 's1', email: 'pat@bu.edu', name: 'Pat', realm_access: { roles: [] } } as any;
const stranger = { sub: 's9', email: 'x@bu.edu', realm_access: { roles: [] } } as any;
const input = {
  type: BugType.BUG,
  name: 'Total wrong',
  importance: BugSeverity.MAJOR,
  areas: ['Invoicing'],
  subAreas: [],
  details: { summary: 'Off by one' },
  canvasUrl: 'https://canvas/x',
  canvasVersion: 'v0.10.0',
  userAgent: 'UA'
};
const savedReport = {
  _id: 'r1',
  type: BugType.BUG,
  name: 'Total wrong',
  description: 'Off by one',
  severity: BugSeverity.MAJOR,
  areas: ['Invoicing'],
  subAreas: [],
  canvasUrl: 'https://canvas/x',
  canvasVersion: 'v0.10.0',
  reporterSub: 's1',
  reporterName: 'Pat',
  reporterEmail: 'pat@bu.edu',
  reporterRole: 'Client',
  createdAt: new Date('2026-11-12T10:00:00Z'),
  notionPageId: null as string | null,
  attachments: [] as any[]
};
const row = (env: string): ReturnType<typeof pageToRow> =>
  pageToRow({ id: 'page-1', last_edited_time: '2026-11-12T00:00:00Z', parent: { data_source_id: 'ds-1' }, properties: { 'Canvas Env': { type: 'select', select: { name: env } } } });

function harness(over: { report?: any; rowEnv?: string; isMine?: boolean; viaParent?: boolean; staff?: boolean; createPage?: jest.Mock; existingFiles?: any[]; existingRows?: any[] } = {}): any {
  const report = { ...savedReport, ...(over.report ?? {}) };
  const client: any = {
    createPage: over.createPage ?? jest.fn(async () => ({ id: 'page-1' })),
    getPage: jest.fn(async () => ({
      id: 'page-1',
      last_edited_time: '2026-11-12T00:00:00Z',
      parent: { data_source_id: 'ds-1' },
      properties: { 'Canvas Env': { type: 'select', select: { name: 'Prod' } }, Files: { type: 'files', files: over.existingFiles ?? [] } }
    })),
    queryAll: jest.fn(async () => over.existingRows ?? []),
    uploadFile: jest.fn(async (name: string) => `fu-${name}`),
    updatePage: jest.fn(async () => ({})),
    createComment: jest.fn(async () => ({ id: 'c1', created_time: '2026-11-12T11:00:00Z' }))
  };
  const bugs: any = {
    settings,
    schemaInfo: jest.fn(async () => ({ areas: ['Invoicing'], subAreas: [], researchGroups: [], occurrencesType: 'number', title: null })),
    maxUploadBytes: jest.fn(async () => 5 * 1024 * 1024),
    invalidateList: jest.fn(),
    // the real masking rule, so the spec cannot drift from it
    hideNotionError: (err: unknown, user: any) => (NotionBugsService.prototype as any).hideNotionError.call({ logger: { warn: jest.fn() } }, err, user),
    rowForUser: jest.fn(async () => ({
      row: row(over.rowEnv ?? 'Prod'),
      viewer: { staff: !!over.staff, env: CanvasEnv.PROD, myReportIds: new Set(['r1']) },
      scope: { isMine: over.isMine ?? true, viaParent: !!over.viaParent }
    }))
  };
  let claimed = false;
  const reports: any = {
    createReport: jest.fn(async () => report),
    findById: jest.fn(async () => report),
    claimNotionInsert: jest.fn(async () => {
      if (claimed) return null;
      claimed = true;
      return report;
    }),
    releaseNotionClaim: jest.fn(async () => {
      claimed = false;
    }),
    setNotionPageId: jest.fn(async (_id: string, pageId: string) => {
      report.notionPageId = pageId;
    }),
    addAttachments: jest.fn(async (_id: string, a: any[]) => ({ ...report, attachments: a })),
    // the stored list follows the writes, as Mongo's $addToSet $each and $pull $in do
    addNotionFilesPending: jest.fn(async (_id: string, keys: string[]) => {
      report.notionFilesPending = Array.from(new Set([...(report.notionFilesPending ?? []), ...keys]));
    }),
    clearNotionFilesPending: jest.fn(async (_id: string, keys: string[]) => {
      report.notionFilesPending = (report.notionFilesPending ?? []).filter((k: string) => !keys.includes(k));
    })
  };
  const attachments: any = {
    createPresignedUploadAt: jest.fn(async (prefix: string, f: any) => ({ ...f, key: `${prefix}uuid-${f.filename}`, uploadUrl: 'https://s3/put' })),
    getObject: jest.fn(async () => ({ bytes: new Uint8Array([1, 2]), contentType: 'image/png' })),
    createPresignedDownload: jest.fn(async (key: string) => `https://s3/get/${key}`)
  };
  return { writer: new NotionBugWriterService(client, settings, bugs, reports, attachments), client, bugs, reports, attachments, report };
}

describe('reportBug (R3)', () => {
  it('saves the report with the server-resolved tier, then creates the Notion row stamped with this env', async () => {
    const { writer, reports, client } = harness();
    const saved = await writer.report(input as any, reporter);
    expect(reports.createReport.mock.calls[0][1]).toEqual({ sub: 's1', name: 'Pat', email: 'pat@bu.edu', role: 'Client' });
    const body = client.createPage.mock.calls[0][0];
    expect(body.parent).toEqual({ type: 'data_source_id', data_source_id: 'ds-1' });
    expect(body.properties['Canvas Env']).toEqual({ select: { name: 'Prod' } });
    expect(body.properties['Source Bug ID'].rich_text[0].text.content).toBe('r1');
    expect(body.properties['Canvas Ver'].rich_text[0].text.content).toBe('v0.10.0');
    expect(body.children[0].heading_2.rich_text[0].text.content).toBe('Brief summary');
    expect(reports.setNotionPageId).toHaveBeenCalledWith('r1', 'page1');
    expect(saved.notionPageId).toBe('page1');
  });

  it('writes a legacy report that only has the single area field as a one-item multi-select (A1)', async () => {
    const legacy: any = { ...savedReport };
    delete legacy.areas;
    const { writer, client } = harness({ report: { ...legacy, area: 'Invoicing' } });
    await writer.report(input as any, reporter);
    expect(client.createPage.mock.calls[0][0].properties.Areas).toEqual({ multi_select: [{ name: 'Invoicing' }] });
  });

  it('still succeeds, with notionPageId null, when Notion refuses the row', async () => {
    const { writer } = harness({
      createPage: jest.fn(async () => {
        throw new Error('Notion down');
      })
    });
    const saved = await writer.report(input as any, reporter);
    expect(saved.notionPageId).toBeNull();
  });

  it('saves the report and tells the reporter success while Notion is down, accepting any non-empty area (F14)', async () => {
    const { writer, bugs, reports } = harness({
      createPage: jest.fn(async () => {
        throw new Error('Notion down');
      })
    });
    bugs.schemaInfo.mockResolvedValue({ areas: ['Invoicing'], subAreas: ['Invoice'], researchGroups: [], occurrencesType: null, title: null, fromDefaults: true });
    const saved = await writer.report({ ...input, areas: ['Brand new area'], subAreas: ['Brand new sub'] } as any, reporter);
    expect(reports.createReport).toHaveBeenCalledTimes(1);
    expect(reports.createReport.mock.calls[0][0]).toMatchObject({ areas: ['Brand new area'], subAreas: ['Brand new sub'] });
    expect(saved.notionPageId).toBeNull();
  });

  it('still requires an area when the options are only the defaults (F14)', async () => {
    const { writer, bugs } = harness();
    bugs.schemaInfo.mockResolvedValue({ areas: ['Invoicing'], subAreas: [], researchGroups: [], occurrencesType: null, title: null, fromDefaults: true });
    await expect(writer.report({ ...input, areas: ['  '] } as any, reporter)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses an area Notion does not have', async () => {
    const { writer } = harness();
    await expect(writer.report({ ...input, areas: ['Nope'] } as any, reporter)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('Workaround (A9)', () => {
  it('writes the checkbox and the section on intake and again on retry, from the stored report', async () => {
    const stored = { hasWorkaround: true, workaround: 'Reload the tab' };
    const intake = harness({ report: stored });
    await intake.writer.report({ ...input, hasWorkaround: true, details: { ...(input as any).details, workaround: 'Reload the tab' } } as any, reporter);
    expect(intake.reports.createReport.mock.calls[0][0]).toMatchObject({ hasWorkaround: true, details: { workaround: 'Reload the tab' } });
    const retry = harness({ report: stored });
    await retry.writer.retry('r1');
    for (const h of [intake, retry]) {
      const body = h.client.createPage.mock.calls[0][0];
      expect(body.properties.Workaround).toEqual({ checkbox: true });
      const i = body.children.findIndex((b: any) => b.type === 'heading_2' && b.heading_2.rich_text[0].text.content === 'Workaround (If Applicable)');
      expect(i).toBeGreaterThan(-1);
      expect(body.children[i + 1].paragraph.rich_text[0].text.content).toBe('Reload the tab');
    }
  });
  it('writes neither for a feature', async () => {
    const { writer, client } = harness({ report: { type: BugType.FEATURE, hasWorkaround: true, workaround: 'x' } });
    await writer.retry('r1');
    const body = client.createPage.mock.calls[0][0];
    expect(body.properties.Workaround).toBeUndefined();
    expect(JSON.stringify(body.children)).not.toContain('Workaround');
  });
});

describe('attachments (D7)', () => {
  it('lets only the reporter request upload URLs, under the report prefix, within the file rules', async () => {
    const { writer, attachments } = harness();
    await expect(writer.attachmentUploadUrls('r1', [{ filename: 'a.png', contentType: 'image/png', size: 10 }], stranger)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(writer.attachmentUploadUrls('r1', [{ filename: 'run.exe', contentType: 'x', size: 10 }], reporter)).rejects.toBeInstanceOf(BadRequestException);
    await writer.attachmentUploadUrls('r1', [{ filename: 'a.png', contentType: 'image/png', size: 10 }], reporter);
    expect(attachments.createPresignedUploadAt.mock.calls[0][0]).toBe('bugs/r1/attachments/');
  });

  it("records the files and copies them once into the row's Files", async () => {
    const { writer, client, report } = harness();
    report.notionPageId = 'page-1';
    await writer.addAttachments('r1', [{ filename: 'a.png', key: 'bugs/r1/attachments/uuid-a.png', contentType: 'image/png', size: 2 }], reporter);
    expect(client.uploadFile).toHaveBeenCalledWith('a.png', 'image/png', expect.any(Uint8Array));
    expect(client.updatePage).toHaveBeenCalledWith('page-1', { properties: { Files: { files: [{ type: 'file_upload', file_upload: { id: 'fu-a.png' }, name: 'a.png' }] } } });
  });

  const two = [
    { filename: 'a.png', key: 'bugs/r1/attachments/uuid-a.png', contentType: 'image/png', size: 2 },
    { filename: 'b.png', key: 'bugs/r1/attachments/uuid-b.png', contentType: 'image/png', size: 2 }
  ];

  it('copies each file on its own: one failed upload does not drop the other, and its key is recorded as pending (F46)', async () => {
    const { writer, client, reports, report } = harness();
    report.notionPageId = 'page-1';
    client.uploadFile.mockImplementation(async (name: string) => {
      if (name === 'a.png') throw new Error('Notion refused it');
      return `fu-${name}`;
    });
    await writer.addAttachments('r1', two, reporter);
    expect(client.updatePage).toHaveBeenCalledWith('page-1', { properties: { Files: { files: [{ type: 'file_upload', file_upload: { id: 'fu-b.png' }, name: 'b.png' }] } } });
    expect(reports.addNotionFilesPending).toHaveBeenCalledWith('r1', ['bugs/r1/attachments/uuid-a.png']);
  });

  it('records every key as pending when the one update of Files fails (F46)', async () => {
    const { writer, client, reports, report } = harness();
    report.notionPageId = 'page-1';
    client.updatePage.mockRejectedValueOnce(new Error('boom'));
    await writer.addAttachments('r1', two, reporter);
    expect(reports.addNotionFilesPending).toHaveBeenCalledWith(
      'r1',
      two.map((a) => a.key)
    );
  });

  it('refuses a key from another report', async () => {
    const { writer } = harness();
    await expect(writer.addAttachments('r1', [{ filename: 'a.png', key: 'bugs/r2/attachments/uuid-a.png', contentType: 'image/png', size: 2 }], reporter)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reaches a row that already holds files and keeps them: a later batch is attached after the held ones (F52)', async () => {
    const held = { name: 'x.png', type: 'file', file: { url: 'u' } };
    const h = harness({ existingFiles: [held] });
    h.report.notionPageId = 'page-1';
    await h.writer.addAttachments('r1', [two[0]], reporter);
    expect(h.client.updatePage).toHaveBeenCalledWith('page-1', { properties: { Files: { files: [held, { type: 'file_upload', file_upload: { id: 'fu-a.png' }, name: 'a.png' }] } } });
    expect(h.reports.addNotionFilesPending).not.toHaveBeenCalled();
  });

  it('marks an over-limit file pending instead of skipping it silently (F52)', async () => {
    const { writer, client, reports, report } = harness();
    report.notionPageId = 'page-1';
    // intake validates against the limit it read; pushFiles meets a larger file when that limit was a fallback
    await expect(writer.pushFiles('r1', [{ ...two[0], size: 6 * 1024 * 1024 }, two[1]] as any)).resolves.toEqual([two[0].key]);
    expect(client.updatePage).toHaveBeenCalledWith('page-1', { properties: { Files: { files: [{ type: 'file_upload', file_upload: { id: 'fu-b.png' }, name: 'b.png' }] } } });
    expect(reports.addNotionFilesPending).toHaveBeenCalledWith('r1', [two[0].key]);
  });

  it('marks the whole batch pending when getPage fails (F52)', async () => {
    const { writer, client, reports, report } = harness();
    report.notionPageId = 'page-1';
    client.getPage.mockRejectedValueOnce(new Error('down'));
    await writer.addAttachments('r1', two, reporter);
    expect(reports.addNotionFilesPending).toHaveBeenCalledWith(
      'r1',
      two.map((a) => a.key)
    );
  });

  it('marks the batch pending when the report has no Notion row yet (F52)', async () => {
    const { writer, reports } = harness();
    await writer.addAttachments('r1', two, reporter);
    expect(reports.addNotionFilesPending).toHaveBeenCalledWith(
      'r1',
      two.map((a) => a.key)
    );
  });
});

describe('Notion insert claim', () => {
  it('lets only one of two concurrent retries create the row', async () => {
    const { writer, client } = harness();
    const results = await Promise.allSettled([writer.retry('r1'), writer.retry('r1')]);
    expect(client.createPage).toHaveBeenCalledTimes(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ServiceUnavailableException);
    expect(refused.reason.message).toBe('A Notion insert for this report is already in progress, try again shortly.');
  });
  it('refuses intake creation while a claim is held', async () => {
    const { writer, client, reports } = harness();
    await reports.claimNotionInsert('r1');
    await expect(writer.createRow({ ...savedReport } as any)).resolves.toBeNull();
    expect(client.createPage).not.toHaveBeenCalled();
  });
  it('releases the claim when createPage fails', async () => {
    const { writer, reports } = harness({
      createPage: jest.fn(async () => {
        throw new Error('down');
      })
    });
    await expect(writer.createRow({ ...savedReport } as any)).resolves.toBeNull();
    expect(reports.releaseNotionClaim).toHaveBeenCalledWith('r1');
  });
  it('keeps the claim, logs the page id and retries the link once when the row was created but linking failed', async () => {
    const { writer, reports, bugs } = harness();
    reports.setNotionPageId.mockRejectedValue(new Error('mongo down'));
    const errorSpy = jest.spyOn((writer as any).logger, 'error').mockImplementation(() => undefined);
    await expect(writer.createRow({ ...savedReport } as any)).resolves.toBeNull();
    expect(reports.setNotionPageId).toHaveBeenCalledTimes(2);
    expect(errorSpy.mock.calls[0][0]).toContain('page-1');
    expect(reports.releaseNotionClaim).not.toHaveBeenCalled();
    expect(bugs.invalidateList).not.toHaveBeenCalled();
  });
});

describe('retryBugToNotion', () => {
  const pendingKey = 'bugs/r1/attachments/uuid-a.png';
  const kept = { name: 'b.png', type: 'file', file: { url: 'https://notion/b.png', expiry_time: '2026-12-10T12:00:00Z' } };
  const linked = (pending: string[]): any => ({
    report: {
      notionPageId: 'page-1',
      notionFilesPending: pending,
      attachments: [
        { filename: 'a.png', key: pendingKey, contentType: 'image/png', size: 2 },
        { filename: 'b.png', key: 'bugs/r1/attachments/uuid-b.png', contentType: 'image/png', size: 2 }
      ]
    },
    existingFiles: [kept]
  });
  it('on a linked report, re-pushes only the pending files, keeps the ones already there, and clears each that succeeds (F46)', async () => {
    const { writer, client, reports, attachments } = harness(linked([pendingKey]));
    const item = await writer.retry('r1');
    expect(client.createPage).not.toHaveBeenCalled();
    expect(client.queryAll).not.toHaveBeenCalled();
    expect(reports.claimNotionInsert).not.toHaveBeenCalled();
    expect(attachments.getObject).toHaveBeenCalledTimes(1);
    expect(attachments.getObject).toHaveBeenCalledWith(pendingKey);
    expect(client.updatePage).toHaveBeenCalledWith('page-1', { properties: { Files: { files: [kept, { type: 'file_upload', file_upload: { id: 'fu-a.png' }, name: 'a.png' }] } } });
    expect(reports.clearNotionFilesPending).toHaveBeenCalledWith('r1', [pendingKey]);
    expect(item.id).toBe('page-1');
  });
  it('leaves a file pending when its retry fails again, and tells staff which file (F46, F53)', async () => {
    const { writer, client, reports } = harness(linked([pendingKey]));
    client.uploadFile.mockRejectedValue(new Error('still refused'));
    await expect(writer.retry('r1')).rejects.toThrow('1 file still could not be copied to Notion: a.png.');
    await expect(writer.retry('r1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(client.updatePage).not.toHaveBeenCalled();
    expect(reports.clearNotionFilesPending).not.toHaveBeenCalled();
  });
  it('names every file still pending, including an over-limit one (F53)', async () => {
    const h = harness(linked([pendingKey, 'bugs/r1/attachments/uuid-b.png']));
    h.report.attachments[1].size = 6 * 1024 * 1024;
    h.client.uploadFile.mockRejectedValue(new Error('refused'));
    await expect(h.writer.retry('r1')).rejects.toThrow('2 files still could not be copied to Notion: a.png, b.png.');
  });
  it('resolves when nothing remains pending (F53)', async () => {
    const { writer } = harness(linked([pendingKey]));
    await expect(writer.retry('r1')).resolves.toMatchObject({ id: 'page-1' });
  });
  it('still refuses a linked report with nothing pending (F46)', async () => {
    const { writer, client } = harness(linked([]));
    await expect(writer.retry('r1')).rejects.toBeInstanceOf(BadRequestException);
    expect(client.updatePage).not.toHaveBeenCalled();
  });
  it('creates the row, copies the files and returns the item', async () => {
    const { writer, client } = harness({ report: { attachments: [{ filename: 'a.png', key: 'bugs/r1/attachments/uuid-a.png', contentType: 'image/png', size: 2 }] } });
    const item = await writer.retry('r1');
    expect(client.createPage).toHaveBeenCalled();
    expect(client.updatePage).toHaveBeenCalled();
    expect(item.id).toBe('page-1');
  });
  const neverInNotion = (): any => {
    const files = [
      { filename: 'a.png', key: pendingKey, contentType: 'image/png', size: 2 },
      { filename: 'b.png', key: 'bugs/r1/attachments/uuid-b.png', contentType: 'image/png', size: 2 }
    ];
    // intake found no row, so both keys were marked pending (F52)
    return { attachments: files, notionFilesPending: files.map((a) => a.key) };
  };
  const refuseA = async (name: string): Promise<string> => {
    if (name === 'a.png') throw new Error('Notion refused it');
    return `fu-${name}`;
  };
  it('creates the row, then refuses naming the file not copied; the row stays, and the next Retry re-pushes only that file (F56)', async () => {
    const h = harness({ report: neverInNotion() });
    h.client.uploadFile.mockImplementation(refuseA);
    const refused = await h.writer.retry('r1').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ServiceUnavailableException);
    expect((refused as Error).message).toBe('1 file still could not be copied to Notion: a.png.');
    expect(h.client.createPage).toHaveBeenCalledTimes(1);
    expect(h.report.notionPageId).toBe('page1');
    expect(h.client.updatePage).toHaveBeenCalledWith('page1', { properties: { Files: { files: [{ type: 'file_upload', file_upload: { id: 'fu-b.png' }, name: 'b.png' }] } } });
    expect(h.report.notionFilesPending).toEqual([pendingKey]);

    h.client.uploadFile.mockClear().mockImplementation(async (name: string) => `fu-${name}`);
    await expect(h.writer.retry('r1')).resolves.toMatchObject({ id: 'page-1' });
    expect(h.client.createPage).toHaveBeenCalledTimes(1);
    expect(h.client.queryAll).toHaveBeenCalledTimes(1);
    expect(h.reports.claimNotionInsert).toHaveBeenCalledTimes(1);
    expect(h.client.uploadFile.mock.calls.map((c: any[]) => c[0])).toEqual(['a.png']);
    expect(h.report.notionFilesPending).toEqual([]);
  });
  it('links an existing row by Source Bug ID and refuses the same way when a file does not copy (F56)', async () => {
    const h = harness({ report: neverInNotion(), existingRows: [{ id: 'Page-9', last_edited_time: '2026-11-12T00:00:00Z', parent: { data_source_id: 'ds-1' }, properties: {} }] });
    h.client.uploadFile.mockImplementation(refuseA);
    await expect(h.writer.retry('r1')).rejects.toThrow('1 file still could not be copied to Notion: a.png.');
    expect(h.client.createPage).not.toHaveBeenCalled();
    expect(h.reports.setNotionPageId).toHaveBeenCalledWith('r1', 'page9');
    expect(h.report.notionFilesPending).toEqual([pendingKey]);
  });
  it('refuses with a plain message, logging the page id, when the existing row is found but the link write fails (F59)', async () => {
    const h = harness({ report: neverInNotion(), existingRows: [{ id: 'Page-9', last_edited_time: '2026-11-12T00:00:00Z', parent: { data_source_id: 'ds-1' }, properties: {} }] });
    h.reports.setNotionPageId.mockRejectedValue(new Error('mongo down'));
    const logged = jest.spyOn((h.writer as any).logger, 'error').mockImplementation(() => undefined);
    const refused = await h.writer.retry('r1').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ServiceUnavailableException);
    expect((refused as Error).message).toBe('The Notion row exists but could not be linked to this report yet; try again in a minute.');
    expect((refused as Error).message).not.toContain('mongo down');
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('Page-9'));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('mongo down'));
    expect(h.client.createPage).not.toHaveBeenCalled();
    expect(h.reports.claimNotionInsert).not.toHaveBeenCalled();
    expect(h.client.uploadFile).not.toHaveBeenCalled();
    expect(h.client.updatePage).not.toHaveBeenCalled();
    expect(h.bugs.invalidateList).not.toHaveBeenCalled();
    expect(h.report.notionFilesPending).toEqual(neverInNotion().notionFilesPending);
  });
  it('links an existing row with this Source Bug ID instead of creating a duplicate', async () => {
    const { writer, client, reports } = harness({ existingRows: [{ id: 'Page-9', last_edited_time: '2026-11-12T00:00:00Z', parent: { data_source_id: 'ds-1' }, properties: {} }] });
    await writer.retry('r1');
    expect(client.queryAll).toHaveBeenCalledWith('ds-1', { filter: { property: 'Source Bug ID', rich_text: { equals: 'r1' } } });
    expect(client.createPage).not.toHaveBeenCalled();
    expect(reports.setNotionPageId).toHaveBeenCalledWith('r1', 'page9');
  });
  it('re-reads the report before creating, so an in-flight first insert is not duplicated', async () => {
    const { writer, client, reports, report } = harness();
    reports.findById.mockImplementationOnce(async () => report).mockImplementationOnce(async () => ({ ...report, notionPageId: 'page1' }));
    await expect(writer.retry('r1')).rejects.toBeInstanceOf(BadRequestException);
    expect(client.createPage).not.toHaveBeenCalled();
  });
  it('says the row was created but is not linked yet when linking fails after Notion took it, and keeps the claim (F57)', async () => {
    const { writer, client, reports } = harness();
    reports.setNotionPageId.mockRejectedValue(new Error('mongo down'));
    jest.spyOn((writer as any).logger, 'error').mockImplementation(() => undefined);
    const refused = await writer.retry('r1').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ServiceUnavailableException);
    expect((refused as Error).message).toBe('The Notion row was created but is not linked to this report yet. Retry in a couple of minutes to link it.');
    expect((refused as Error).message).not.toContain('mongo down');
    expect(client.createPage).toHaveBeenCalledTimes(1);
    expect(reports.releaseNotionClaim).not.toHaveBeenCalled();
    expect(client.updatePage).not.toHaveBeenCalled();
  });
  it('still says Notion did not accept the row when createPage fails, and releases the claim (F57)', async () => {
    const { writer, reports } = harness({
      createPage: jest.fn(async () => {
        throw new Error('validation_error: raw Notion text');
      })
    });
    const refused = await writer.retry('r1').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ServiceUnavailableException);
    expect((refused as Error).message).toBe('Notion did not accept the row; try again later.');
    expect(reports.releaseNotionClaim).toHaveBeenCalledWith('r1');
    expect(reports.setNotionPageId).not.toHaveBeenCalled();
  });
  it('does not create a row when the Notion lookup fails', async () => {
    const { writer, client } = harness();
    client.queryAll.mockRejectedValueOnce(new Error('boom'));
    await expect(writer.retry('r1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(client.createPage).not.toHaveBeenCalled();
  });
  it('refuses a report already in Notion', async () => {
    const { writer } = harness({ report: { notionPageId: 'page-1' } });
    await expect(writer.retry('r1')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('comments (R6, R8)', () => {
  it("posts as the person, with up to 3 files from this row's prefix", async () => {
    const { writer, client } = harness();
    const prefix = 'bugs/comments/page1/';
    const c = await writer.addComment('page-1', '  Still broken  ', [`${prefix}0f8fad5b-d9cb-469f-a165-70867728950e-a.png`], reporter);
    const body = client.createComment.mock.calls[0][0];
    expect(body.parent).toEqual({ page_id: 'page-1' });
    expect(body.display_name).toEqual({ type: 'custom', custom: { name: 'Pat' } });
    expect(body.rich_text[0].text.content).toBe('Still broken');
    expect(body.attachments).toEqual([{ type: 'file_upload', file_upload_id: 'fu-a.png' }]);
    expect(c).toMatchObject({ id: 'c1', author: 'Pat', text: 'Still broken' });
    expect(c.files).toEqual([{ name: 'a.png', url: `https://s3/get/${prefix}0f8fad5b-d9cb-469f-a165-70867728950e-a.png` }]);
  });

  it("refuses a comment on another env's row, so staging never posts onto prod (R6)", async () => {
    const { writer, client } = harness({ rowEnv: 'Staging', staff: true });
    await expect(writer.addComment('page-1', 'hi', [], reporter)).rejects.toThrow(new ForbiddenException('Comment on this from Staging'));
    expect(client.createComment).not.toHaveBeenCalled();
  });

  it('refuses comments and comment uploads on a merged parent the caller only sees through their own report (A7)', async () => {
    const { writer, client, attachments } = harness({ isMine: false, viaParent: true });
    const msg = 'Comment on your own report, which was merged into this one';
    await expect(writer.addComment('page-1', 'hi', [], reporter)).rejects.toThrow(new ForbiddenException(msg));
    await expect(writer.commentUploadUrls('page-1', [{ filename: 'a.png', contentType: 'image/png', size: 2 }], reporter)).rejects.toThrow(new ForbiddenException(msg));
    expect(client.createComment).not.toHaveBeenCalled();
    expect(attachments.createPresignedUploadAt).not.toHaveBeenCalled();
  });

  it('refuses empty, overlong, too many files, and keys from another row', async () => {
    const { writer } = harness();
    await expect(writer.addComment('page-1', '   ', [], reporter)).rejects.toThrow('Comment cannot be empty.');
    await expect(writer.addComment('page-1', 'x'.repeat(10001), [], reporter)).rejects.toThrow('Comment is too long (10,000 character limit).');
    await expect(writer.addComment('page-1', 'x', ['a', 'b', 'c', 'd'], reporter)).rejects.toThrow('At most 3 files per comment.');
    await expect(writer.addComment('page-1', 'x', ['bugs/comments/other/uuid-a.png'], reporter)).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('Notion failures on the comment write path (F23)', () => {
    const key = 'bugs/comments/page1/0f8fad5b-d9cb-469f-a165-70867728950e-a.png';
    const raw = 'Could not find page with ID 1234 (restricted_resource)';
    for (const call of ['createComment', 'uploadFile'] as const) {
      it(`hides the raw Notion text from a client when ${call} rejects, and keeps it for staff`, async () => {
        const h = harness();
        h.client[call].mockRejectedValue(new NotionApiError(404, 'object_not_found', raw));
        const err = await h.writer.addComment('page-1', 'hi', [key], reporter).catch((e: any) => e);
        expect(err).toBeInstanceOf(ServiceUnavailableException);
        expect(String(err.message)).not.toMatch(/Could not find|restricted_resource|1234/);

        const s = harness({ staff: true });
        s.client[call].mockRejectedValue(new NotionApiError(404, 'object_not_found', raw));
        await expect(s.writer.addComment('page-1', 'hi', [key], { ...reporter, realm_access: { roles: ['technician'] } })).rejects.toThrow(/Could not find page/);
      });
    }
  });

  it('issues comment upload URLs under the row prefix, at most 3', async () => {
    const { writer, attachments } = harness();
    await writer.commentUploadUrls('page-1', [{ filename: 'a.png', contentType: 'image/png', size: 2 }], reporter);
    expect(attachments.createPresignedUploadAt.mock.calls[0][0]).toBe('bugs/comments/page1/');
    const four = Array.from({ length: 4 }, (_, i) => ({ filename: `${i}.png`, contentType: 'image/png', size: 2 }));
    await expect(writer.commentUploadUrls('page-1', four, reporter)).rejects.toThrow('At most 3 files.');
  });
});
