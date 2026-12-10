import { BugSeverity } from '../bug-report/bug-report.model';
import { BugStatus, BugType, CanvasEnv } from './notion-bugs.enums';
import { P, STATUS_NAMES } from './notion-bug-schema';
import { buildBodyBlocks, buildRowProperties, commentToBugComment, describeUserAgent, fileNameFromKey, pageToRow, richTextChunks } from './notion-bug.mapper';

const rt = (s: string): any[] => [{ plain_text: s, text: { content: s } }];
const page = {
  id: 'aaaa-bbbb',
  url: 'https://www.notion.so/aaaabbbb',
  last_edited_time: '2026-11-10T12:00:00.000Z',
  in_trash: false,
  parent: { type: 'data_source_id', data_source_id: 'ds-1' },
  properties: {
    Name: { type: 'title', title: rt('Invoice total wrong') },
    Type: { type: 'select', select: { name: 'Bug' } },
    Status: { type: 'status', status: { name: 'In Progress' } },
    Workaround: { type: 'checkbox', checkbox: true },
    Importance: { type: 'select', select: { name: 'Major' } },
    Areas: { type: 'multi_select', multi_select: [{ name: 'Invoicing' }, { name: 'Jobs' }] },
    'Sub-areas': { type: 'multi_select', multi_select: [{ name: 'Invoice' }] },
    Owner: { type: 'people', people: [{ id: 'u1', name: 'Dana' }, { id: 'u2' }] },
    Reporter: { type: 'rich_text', rich_text: rt('Pat Client') },
    'Reporter Email': { type: 'email', email: 'pat@bu.edu' },
    'Reporter Role': { type: 'select', select: { name: 'Client' } },
    'Research Groups': { type: 'multi_select', multi_select: [{ name: 'DAMP' }] },
    'Canvas Env': { type: 'select', select: { name: 'Staging' } },
    'Canvas Ver': { type: 'rich_text', rich_text: rt('staging-abc1234') },
    'Canvas Link/URL': { type: 'url', url: 'https://canvas/x' },
    Occurrences: { type: 'formula', formula: { type: 'number', number: 3 } },
    'Parent item': { type: 'relation', relation: [] },
    'Sub-items': { type: 'relation', relation: [{ id: 'sub-1' }] },
    'Source Bug ID': { type: 'rich_text', rich_text: rt('64a0000000000000000000aa') },
    'Reported on': { type: 'date', date: { start: '2026-11-09' } },
    'Closed on': { type: 'date', date: null },
    'ClickUp link [Deprecated]': { type: 'url', url: 'https://app.clickup.com/t/1' },
    Files: { type: 'files', files: [{ name: 'shot.png', type: 'file', file: { url: 'https://s3/shot.png', expiry_time: '2026-11-10T13:00:00.000Z' } }] }
  }
};

describe('pageToRow', () => {
  it('reads every column by its schema name', () => {
    const row = pageToRow(page);
    expect(row).toMatchObject({
      id: 'aaaa-bbbb',
      name: 'Invoice total wrong',
      type: BugType.BUG,
      status: BugStatus.IN_PROGRESS,
      importance: BugSeverity.MAJOR,
      areas: ['Invoicing', 'Jobs'],
      subAreas: ['Invoice'],
      owners: [
        { id: 'u1', name: 'Dana' },
        { id: 'u2', name: 'Notion user' }
      ],
      reporterName: 'Pat Client',
      reporterEmail: 'pat@bu.edu',
      reporterRole: 'Client',
      researchGroups: ['DAMP'],
      canvasEnv: CanvasEnv.STAGING,
      canvasVersion: 'staging-abc1234',
      canvasUrl: 'https://canvas/x',
      occurrences: 3,
      parentId: null,
      subItemIds: ['sub-1'],
      sourceBugId: '64a0000000000000000000aa',
      hasWorkaround: true,
      closedOn: null,
      clickupUrl: 'https://app.clickup.com/t/1',
      dataSourceId: 'ds-1',
      inTrash: false,
      url: 'https://www.notion.so/aaaabbbb'
    });
    expect(row.reportedOn?.toISOString()).toBe('2026-11-09T00:00:00.000Z');
    expect(row.files).toEqual([{ name: 'shot.png', url: 'https://s3/shot.png', expiresAt: new Date('2026-11-10T13:00:00.000Z') }]);
  });

  it('survives an empty migrated row: Open, one occurrence, no env', () => {
    const row = pageToRow({ id: 'x', last_edited_time: '2026-11-01T00:00:00Z', properties: { Occurrences: { type: 'number', number: null } } });
    expect(row).toMatchObject({ name: 'Untitled', status: BugStatus.OPEN, occurrences: 1, canvasEnv: null, type: null, sourceBugId: null });
  });
});

describe('Status names (A8, A12)', () => {
  const statusPage = (name: string): any => ({ id: 'x', last_edited_time: '2026-11-01T00:00:00Z', properties: { Status: { type: 'status', status: { name } } } });
  it('round-trips all nine Notion names to their enum, in database order', () => {
    const names = ['Triaging', 'Needs Clarification', 'Open', 'Queued', 'In Progress', 'In Review', 'Duplicate', 'Canceled', 'Completed'];
    expect(Object.values(BugStatus)).toEqual(['TRIAGING', 'NEEDS_CLARIFICATION', 'OPEN', 'QUEUED', 'IN_PROGRESS', 'IN_REVIEW', 'DUPLICATE', 'CANCELED', 'COMPLETED']);
    expect(Object.values(STATUS_NAMES)).toEqual(names);
    for (const name of names) {
      const status = pageToRow(statusPage(name)).status;
      expect(STATUS_NAMES[status]).toBe(name);
    }
  });
  it('reads a name Canvas does not know (an old one) as Open', () => {
    for (const old of ['On hold', 'Blocked', 'Review', 'Closed']) expect(pageToRow(statusPage(old)).status).toBe(BugStatus.OPEN);
  });
});

describe('Type Other (A13)', () => {
  const typed = (name: string): any => ({
    id: 'x',
    last_edited_time: '2026-11-01T00:00:00Z',
    properties: { Type: { type: 'select', select: { name } }, Workaround: { type: 'checkbox', checkbox: true } }
  });
  it('reads an Other row as OTHER with no workaround flag', () => {
    const row = pageToRow(typed('Other'));
    expect(row.type).toBe(BugType.OTHER);
    expect(row.hasWorkaround).toBeNull();
  });
  it('still reads a Bug row workaround flag', () => {
    expect(pageToRow(typed('Bug')).hasWorkaround).toBe(true);
  });
});

describe('Workaround and optional columns (A9, A10)', () => {
  const bare = (properties: any): any => ({ id: 'x', last_edited_time: '2026-11-01T00:00:00Z', properties });
  it('reads the checkbox for a Bug and null for a Feature or an absent column', () => {
    expect(pageToRow(bare({ Type: { type: 'select', select: { name: 'Bug' } }, Workaround: { type: 'checkbox', checkbox: false } })).hasWorkaround).toBe(false);
    expect(pageToRow(bare({ Type: { type: 'select', select: { name: 'Bug' } }, Workaround: { type: 'checkbox', checkbox: true } })).hasWorkaround).toBe(true);
    expect(pageToRow(bare({ Type: { type: 'select', select: { name: 'Feature' } }, Workaround: { type: 'checkbox', checkbox: true } })).hasWorkaround).toBeNull();
    expect(pageToRow(bare({ Type: { type: 'select', select: { name: 'Bug' } } })).hasWorkaround).toBeNull();
  });
  it('reads Epic, User Story, ClickUp link and Started On as null when the database lacks them', () => {
    const row = pageToRow(bare({ Name: { type: 'title', title: rt('x') } }));
    expect(row).toMatchObject({ epic: null, userStory: null, clickupUrl: null });
    expect(P.startedOn).toBe('Started On');
  });
});

describe('writing a row (R3)', () => {
  const input = {
    name: 'Invoice total wrong',
    type: BugType.BUG,
    importance: BugSeverity.MAJOR,
    areas: ['Invoicing', 'Jobs'],
    subAreas: ['Invoice'],
    canvasUrl: 'https://canvas/x',
    env: CanvasEnv.PROD,
    canvasVersion: 'v0.10.0',
    reporterName: 'Pat',
    reporterEmail: 'pat@bu.edu',
    reporterRole: 'Client',
    reportedOn: new Date('2026-11-09T15:00:00Z'),
    sourceBugId: '64a0'
  };

  it('stamps Reported on with the calendar date in Boston, not UTC (F16)', () => {
    const on = (iso: string): any => (buildRowProperties({ ...input, reportedOn: new Date(iso) }, { occurrencesType: 'number' }) as any)['Reported on'].date.start;
    expect(on('2026-11-10T01:30:00Z')).toBe('2026-11-09'); // 8:30 pm EST on the 9th
    expect(on('2026-07-10T02:30:00Z')).toBe('2026-07-09'); // 10:30 pm EDT on the 9th
    expect(on('2026-11-09T15:00:00Z')).toBe('2026-11-09');
  });

  it('writes the intake columns and nothing else', () => {
    const props = buildRowProperties(input, { occurrencesType: 'number' });
    expect(Object.keys(props).sort()).toEqual(
      [
        'Areas',
        'Canvas Env',
        'Canvas Link/URL',
        'Canvas Ver',
        'Importance',
        'Name',
        'Occurrences',
        'Reported on',
        'Reporter',
        'Reporter Email',
        'Reporter Role',
        'Source Bug ID',
        'Status',
        'Sub-areas',
        'Type',
        'Workaround'
      ].sort()
    );
    expect(props.Workaround).toEqual({ checkbox: false });
    expect(props.Areas).toEqual({ multi_select: [{ name: 'Invoicing' }, { name: 'Jobs' }] });
    expect(props.Status).toEqual({ status: { name: 'Triaging' } }); // A12: intake writes Triaging
    expect(props.Type).toEqual({ select: { name: 'Bug' } });
    expect(props.Importance).toEqual({ select: { name: 'Major' } });
    expect(props['Canvas Env']).toEqual({ select: { name: 'Prod' } });
    expect(props['Reported on']).toEqual({ date: { start: '2026-11-09' } });
    expect(props.Occurrences).toEqual({ number: 1 });
  });

  it('writes the Workaround checkbox for a Bug only (A9)', () => {
    expect(buildRowProperties({ ...input, hasWorkaround: true }, { occurrencesType: 'number' }).Workaround).toEqual({ checkbox: true });
    expect(buildRowProperties({ ...input, hasWorkaround: false }, { occurrencesType: 'number' }).Workaround).toEqual({ checkbox: false });
    expect(buildRowProperties(input, { occurrencesType: 'number' }).Workaround).toEqual({ checkbox: false });
    expect(buildRowProperties({ ...input, type: BugType.FEATURE, hasWorkaround: true }, { occurrencesType: 'number' }).Workaround).toBeUndefined();
  });

  it('leaves Occurrences alone once it is a formula', () => {
    expect(buildRowProperties(input, { occurrencesType: 'formula' }).Occurrences).toBeUndefined();
  });

  it('splits long text into 2000-character rich-text pieces', () => {
    const chunks = richTextChunks('x'.repeat(4500));
    expect(chunks.map((c: any) => c.text.content.length)).toEqual([2000, 2000, 500]);
    expect(richTextChunks('')).toEqual([]);
  });

  it('writes every heading for the type, in order, with a placeholder for an empty field, then Environment (A4)', () => {
    const blocks = buildBodyBlocks(
      { summary: 'Total is off', expected: '$10', proposedIdea: 'ignored for bugs', otherNotes: '' },
      BugType.BUG,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );
    const text = blocks.map((b: any) => `${b.type}:${b[b.type].rich_text.map((t: any) => t.text.content).join('')}`);
    const none = 'paragraph:_No information provided._';
    expect(text).toEqual([
      'heading_2:Brief summary',
      'paragraph:Total is off',
      'heading_2:Steps to reproduce',
      none,
      'heading_2:Expected behavior',
      'paragraph:$10',
      'heading_2:Actual behavior',
      none,
      'heading_2:Workaround (If Applicable)',
      none,
      'heading_2:Other notes',
      none,
      'heading_2:Environment',
      'paragraph:Chrome 131 on macOS'
    ]);
  });

  it('uses the Feature sections for a feature', () => {
    const blocks = buildBodyBlocks({ summary: 'Export', proposedIdea: 'CSV button', stepsToReproduce: 'n/a' }, BugType.FEATURE, null);
    expect(blocks.filter((b: any) => b.type === 'heading_2').map((b: any) => b.heading_2.rich_text[0].text.content)).toEqual(['Brief summary', 'Proposed idea', 'Other notes', 'Environment']);
    const withWorkaround = buildBodyBlocks({ summary: 'Export', workaround: 'ignored' }, BugType.FEATURE, null);
    expect(JSON.stringify(withWorkaround)).not.toContain('Workaround');
  });
});

describe('small helpers', () => {
  it('describes common browsers', () => {
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0')).toBe('Edge 130 on Windows');
    expect(describeUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0')).toBe('Firefox 132 on Linux');
    expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')).toBe('Safari 17 on iOS');
    expect(describeUserAgent(null)).toBe('Unknown browser on unknown OS');
  });

  it('maps a Notion comment, preferring the custom display name', () => {
    const c = commentToBugComment({
      id: 'c1',
      created_time: '2026-11-10T10:00:00.000Z',
      display_name: { type: 'custom', resolved_name: 'Pat Client' },
      created_by: { id: 'bot' },
      rich_text: rt('Still happening'),
      attachments: [{ category: 'image', file: { url: 'https://s3/a/b/shot%201.png?sig=1', expiry_time: '2026-11-10T11:00:00.000Z' } }]
    });
    expect(c).toEqual({
      id: 'c1',
      author: 'Pat Client',
      text: 'Still happening',
      createdAt: new Date('2026-11-10T10:00:00.000Z'),
      files: [{ name: 'shot 1.png', url: 'https://s3/a/b/shot%201.png?sig=1', expiresAt: new Date('2026-11-10T11:00:00.000Z') }]
    });
    expect(commentToBugComment({ id: 'c2', created_time: '2026-11-10T10:00:00.000Z', rich_text: [] }).author).toBe('Notion user');
  });

  it('recovers the original file name from an S3 key', () => {
    expect(fileNameFromKey('bugs/abc/attachments/0f8fad5b-d9cb-469f-a165-70867728950e-shot.png')).toBe('shot.png');
  });
});
