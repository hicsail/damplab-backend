import { NotionApiError } from './notion.client';
import { explainNotionError, formatNotionCheck, notionCheckFailed, PROBE_TITLE, runNotionCheck } from './notion-check';
import { readNotionBugSettings } from './notion-bug-settings';
import { EXPECTED_PROPERTY_TYPES, OPTIONAL_PROPERTIES, REQUIRED_PROPERTIES, STATUS_NAMES } from './notion-bug-schema';

const settings = readNotionBugSettings({ apiToken: 't', dataSourceId: 'ds1', canvasEnv: 'Staging' });
const statusOptions = Object.values(STATUS_NAMES).map((name) => ({ name }));
const allProps: any = Object.fromEntries([...REQUIRED_PROPERTIES, ...OPTIONAL_PROPERTIES].map((p) => [p, { type: EXPECTED_PROPERTY_TYPES[p][0] }]));
allProps.Status = { type: 'status', status: { options: statusOptions } };

function fakeClient(over: Partial<Record<string, jest.Mock>> = {}): any {
  return {
    getMe: jest.fn(async () => ({ name: 'Canvas', bot: { workspace_name: 'DAMP Lab', workspace_limits: { max_file_upload_size_in_bytes: 5242880 } } })),
    getDataSource: jest.fn(async () => ({ title: [{ plain_text: '🐞 Bug Triage (Testing)' }], properties: allProps })),
    request: jest.fn(async () => ({ results: [] })),
    createPage: jest.fn(async () => ({ id: 'probe1' })),
    createComment: jest.fn(async () => ({ id: 'c1' })),
    updatePage: jest.fn(async () => ({})),
    ...over
  };
}

describe('runNotionCheck', () => {
  it('reports every fact and probes writes, then trashes the probe row', async () => {
    const client = fakeClient();
    const r = await runNotionCheck(client, settings, { probeWrites: true });
    expect(r).toMatchObject({
      configured: true,
      reachable: true,
      botName: 'Canvas',
      workspaceName: 'DAMP Lab',
      dataSourceTitle: '🐞 Bug Triage (Testing)',
      canRead: true,
      canInsert: true,
      canComment: true,
      maxUploadBytes: 5242880,
      missingProperties: [],
      optionalMissing: [],
      statusMismatches: [],
      errors: [],
      probedWrites: true
    });
    const created = client.createPage.mock.calls[0][0];
    expect(created.parent).toEqual({ type: 'data_source_id', data_source_id: 'ds1' });
    expect(created.properties.Name.title[0].text.content).toBe(PROBE_TITLE);
    expect(created.properties['Canvas Env']).toEqual({ select: { name: 'Staging' } });
    expect(created.properties.Status).toEqual({ status: { name: 'Triaging' } }); // A12
    expect(client.updatePage).toHaveBeenCalledWith('probe1', { in_trash: true });
  });

  it('writes nothing when probeWrites is false (D4)', async () => {
    const client = fakeClient();
    const r = await runNotionCheck(client, settings, { probeWrites: false });
    expect(client.createPage).not.toHaveBeenCalled();
    expect(r).toMatchObject({ canRead: true, canInsert: false, canComment: false, probedWrites: false, errors: [] });
  });

  it('names a missing env var and calls nothing', async () => {
    const client = fakeClient();
    const r = await runNotionCheck(client, readNotionBugSettings({ apiToken: 't' }), { probeWrites: true });
    expect(r.configured).toBe(false);
    expect(r.errors[0]).toContain('NOTION_BUG_DATA_SOURCE_ID');
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it('names columns the database lacks, e.g. Importance still called Severity', async () => {
    const props = { ...allProps } as any;
    delete props.Importance;
    props.Severity = { type: 'select' };
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.missingProperties).toEqual(['Importance']);
    expect(r.errors).toEqual([]);
    expect(notionCheckFailed(r)).toBe(true);
    const lines = formatNotionCheck(r);
    expect(lines.filter((l) => l.startsWith('✗') && l.includes('Importance'))).toHaveLength(1);
    expect(lines).not.toContain('All checks passed.'); // F44: the pass line reads notionCheckFailed, not r.errors
  });

  it('treats Workaround as required (A9)', async () => {
    const props = { ...allProps } as any;
    delete props.Workaround;
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.missingProperties).toEqual(['Workaround']);
    expect(r.errors).toEqual([]);
    expect(notionCheckFailed(r)).toBe(true);
  });

  it('lists missing optional columns as a note, not an error (A10)', async () => {
    const props = { ...allProps } as any;
    for (const o of ['Epic', 'User Story', 'ClickUp link [Deprecated]', 'Started On']) delete props[o];
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.errors).toEqual([]);
    expect(r.missingProperties).toEqual([]);
    expect(r.optionalMissing).toEqual(['Epic', 'User Story', 'ClickUp link [Deprecated]', 'Started On']);
    const lines = formatNotionCheck(r);
    expect(lines).toContain('Optional columns not in this database (shown as empty): Epic, User Story, ClickUp link [Deprecated], Started On');
    expect(lines).toContain('All checks passed.');
  });

  it('still type-checks an optional column that is present (A10)', async () => {
    const props = { ...allProps, Epic: { type: 'select' } } as any;
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.errors[0]).toMatch(/Column Epic is type select/);
  });

  it('fails when the database lacks a status Canvas expects (A10)', async () => {
    const props = { ...allProps, Status: { type: 'status', status: { options: statusOptions.filter((o) => o.name !== 'Duplicate') } } };
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.statusMismatches).toEqual(['Canvas expects the status "Duplicate"; the database has no such option.']);
    expect(r.errors).toEqual([]);
    expect(notionCheckFailed(r)).toBe(true);
    const lines = formatNotionCheck(r);
    expect(lines.filter((l) => l === `✗ ${r.statusMismatches[0]}`)).toHaveLength(1);
    expect(lines).not.toContain('All checks passed.'); // F44
  });

  it('fails when the database has a status Canvas does not know (A10)', async () => {
    const props = { ...allProps, Status: { type: 'status', status: { options: [...statusOptions, { name: 'Blocked' }] } } };
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.statusMismatches).toEqual(['The database status "Blocked" is unknown to Canvas (it would show as Open).']);
    expect(r.errors).toEqual([]);
    expect(notionCheckFailed(r)).toBe(true);
  });

  it('names a case-only status difference once, as a rename, and not as expected/unknown (F45)', async () => {
    const options = statusOptions.map((o) => (o.name === 'In Progress' ? { name: 'In progress' } : o));
    const props = { ...allProps, Status: { type: 'status', status: { options } } };
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.statusMismatches).toEqual(['The database status "In progress" differs only in case from "In Progress"; rename it in Notion.']);
    expect(notionCheckFailed(r)).toBe(true);
  });

  it('passes on the nine-option fixture (A12)', async () => {
    expect(statusOptions.map((o) => o.name)).toEqual(['Triaging', 'Needs Clarification', 'Open', 'Queued', 'In Progress', 'In Review', 'Duplicate', 'Canceled', 'Completed']);
    const r = await runNotionCheck(fakeClient(), settings, { probeWrites: false });
    expect(r.statusMismatches).toEqual([]);
    expect(notionCheckFailed(r)).toBe(false);
  });

  it('reports a column whose Notion type is not what Canvas reads, e.g. Status as select', async () => {
    const props = { ...allProps, Status: { type: 'select' } } as any;
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.missingProperties).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/Column Status is type select.*expected status/);
  });

  it('accepts either a number or a formula for Occurrences', async () => {
    const props = { ...allProps, Occurrences: { type: 'number' } } as any;
    const r = await runNotionCheck(fakeClient({ getDataSource: jest.fn(async () => ({ title: [], properties: props })) }), settings, { probeWrites: false });
    expect(r.errors).toEqual([]);
  });

  it('explains 401, 404 and 403 plainly', async () => {
    const r401 = await runNotionCheck(
      fakeClient({
        getMe: jest.fn(async () => {
          throw new NotionApiError(401, 'unauthorized', 'API token is invalid.');
        })
      }),
      settings,
      { probeWrites: true }
    );
    expect(r401.reachable).toBe(false);
    expect(r401.errors[0]).toMatch(/rejected the token.*401.*NOTION_API_TOKEN/);
    const r404 = await runNotionCheck(
      fakeClient({
        getDataSource: jest.fn(async () => {
          throw new NotionApiError(404, 'object_not_found', 'x');
        })
      }),
      settings,
      { probeWrites: true }
    );
    expect(r404.errors[0]).toMatch(/404.*Connect the integration/);
    const r403 = await runNotionCheck(
      fakeClient({
        createComment: jest.fn(async () => {
          throw new NotionApiError(403, 'restricted_resource', 'x');
        })
      }),
      settings,
      { probeWrites: true }
    );
    expect(r403).toMatchObject({ canInsert: true, canComment: false });
    expect(r403.errors[0]).toMatch(/refused commenting.*403/);
  });

  it('does not count a clean result as failed, and counts an unstructured error', () => {
    const base = {
      configured: true,
      reachable: true,
      botName: null,
      workspaceName: null,
      dataSourceTitle: null,
      canRead: true,
      canInsert: false,
      canComment: false,
      maxUploadBytes: null,
      missingProperties: [],
      optionalMissing: [],
      statusMismatches: [],
      errors: [],
      probedWrites: false
    };
    expect(notionCheckFailed(base)).toBe(false);
    expect(notionCheckFailed({ ...base, errors: ['x'] })).toBe(true);
    expect(formatNotionCheck({ ...base, errors: ['x'] })).toContain('✗ x');
  });

  it('formats a readable report', () => {
    const lines = formatNotionCheck({
      configured: true,
      reachable: true,
      botName: 'Canvas',
      workspaceName: 'DAMP Lab',
      dataSourceTitle: 'Bug Triage',
      canRead: true,
      canInsert: false,
      canComment: false,
      maxUploadBytes: 5242880,
      missingProperties: [],
      optionalMissing: [],
      statusMismatches: [],
      errors: [],
      probedWrites: false
    });
    expect(lines).toEqual([
      'Bot: Canvas (DAMP Lab)',
      'Data source: Bug Triage',
      'Read: ok',
      'Create a row: skipped (--read-only)',
      'Comment: skipped (--read-only)',
      'Upload limit: 5.0 MB',
      'Missing properties: none',
      'All checks passed.'
    ]);
    expect(explainNotionError(new Error('boom'), 'reading')).toBe('Unexpected error while reading: boom');
  });
});
