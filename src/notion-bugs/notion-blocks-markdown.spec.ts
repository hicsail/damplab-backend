import { buildBodyBlocks } from './notion-bug.mapper';
import { BugType } from './notion-bugs.enums';
import { blocksToMarkdown, escapeMarkdown, parseDetails, unescapeMarkdown } from './notion-blocks-markdown';

const rt = (s: string, extra: any = {}): any[] => [{ plain_text: s, annotations: {}, ...extra }];
const b = (type: string, body: any, more: any = {}): any => ({ type, [type]: body, ...more });

describe('blocksToMarkdown (R8)', () => {
  it('renders headings, paragraphs, lists, code, quotes, callouts, dividers, files and images', () => {
    const md = blocksToMarkdown([
      b('heading_2', { rich_text: rt('Brief summary') }),
      b('paragraph', {
        rich_text: [
          { plain_text: 'Total ', annotations: {} },
          { plain_text: 'wrong', annotations: { bold: true } }
        ]
      }),
      b('bulleted_list_item', { rich_text: rt('one') }, { children: [b('bulleted_list_item', { rich_text: rt('nested') })] }),
      b('numbered_list_item', { rich_text: rt('first') }),
      b('numbered_list_item', { rich_text: rt('second') }),
      b('code', { rich_text: rt('x = 1'), language: 'typescript' }),
      b('quote', { rich_text: rt('said') }),
      b('callout', { rich_text: rt('note'), icon: { emoji: '💡' } }),
      b('divider', {}),
      b('image', { type: 'file', file: { url: 'https://s3/i.png' }, caption: [] }),
      b('file', { type: 'file', file: { url: 'https://s3/f.pdf' }, name: 'f.pdf', caption: [] }),
      b('table', {})
    ]);
    expect(md.split('\n\n')).toEqual([
      '## Brief summary',
      'Total **wrong**',
      '- one',
      '  - nested',
      '1. first',
      '2. second',
      '```typescript\nx = 1\n```',
      '> said',
      '> 💡 note',
      '---',
      '![image](https://s3/i.png)',
      '[f.pdf](https://s3/f.pdf)',
      '_[Unsupported Notion block: table]_'
    ]);
  });
});

describe('parseDetails', () => {
  it('reads the sections Canvas wrote back out of the body', () => {
    const md = '## Brief summary\n\nTotal is off\n\n## Steps to reproduce\n\n1. Open invoice\n\n## Environment\n\nChrome 131 on macOS\n\n## Other notes\n\nurgent';
    expect(parseDetails(md)).toEqual({ summary: 'Total is off', stepsToReproduce: '1. Open invoice', otherNotes: 'urgent' });
  });
  it('reads the empty-field placeholder, escaped or not, as empty (A4)', () => {
    const md = '## Brief summary\n\nTotal is off\n\n## Steps to reproduce\n\n_No information provided._\n\n## Expected behavior\n\n\\_No information provided.\\_\n\n## Other notes\n\nurgent';
    expect(parseDetails(md)).toEqual({ summary: 'Total is off', otherNotes: 'urgent' });
  });
  it('reads the Workaround (If Applicable) section, and its placeholder as empty (A9)', () => {
    expect(parseDetails('## Actual behavior\n\nx\n\n## Workaround (If Applicable)\n\nRe-open the tab\n\n## Other notes\n\ny')).toEqual({ actual: 'x', workaround: 'Re-open the tab', otherNotes: 'y' });
    expect(parseDetails('## workaround (if applicable)\n\nlower case heading')).toEqual({ workaround: 'lower case heading' });
    expect(parseDetails('## Workaround (If Applicable)\n\n_No information provided._\n\n## Other notes\n\ny')).toEqual({ otherNotes: 'y' });
  });
  it('returns nothing for a hand-written page', () => {
    expect(parseDetails('Just some text')).toEqual({});
  });
});

describe('reporter-written text survives the round trip as text (F4, F18)', () => {
  const roundTrip = (details: any): { md: string; parsed: any } => {
    const md = blocksToMarkdown(buildBodyBlocks(details, BugType.BUG, 'Mozilla/5.0 Chrome/131'));
    return { md, parsed: parseDetails(md) };
  };

  it('reads an empty field written as the placeholder back as empty (A4)', () => {
    const { md, parsed } = roundTrip({ summary: 'Only this' });
    expect(md).toContain('## Steps to reproduce');
    expect(parsed).toEqual({ summary: 'Only this' });
  });

  it('keeps a pasted "## " line inside its own field (F4)', () => {
    const { parsed } = roundTrip({ summary: 'It breaks\n## Steps to reproduce\nfake steps', stepsToReproduce: 'real steps' });
    expect(parsed.stepsToReproduce).toBe('real steps');
    expect(parsed.summary).toContain('It breaks');
    expect(parsed.summary).toContain('fake steps');
  });

  it('does not let a pasted heading overwrite a known section (F4)', () => {
    const { parsed } = roundTrip({ summary: 'Hi\n## Brief summary\nforged', otherNotes: 'n' });
    expect(parsed.summary).toContain('Hi');
    expect(parsed.summary).toContain('forged');
    expect(parsed.otherNotes).toBe('n');
  });

  it('does not emit a remote image or a link from reporter text (F18)', () => {
    const { md } = roundTrip({ summary: '![x](https://example.com/pixel.png) and [Canvas login](https://phish.example)' });
    expect(md).not.toMatch(/(^|[^\\])!\[/);
    expect(md).not.toMatch(/(^|[^\\])\[Canvas login\]\(/);
    expect(md).toContain('\\[Canvas login\\]');
  });

  it('escapes a file name so it cannot close its own link (F18)', () => {
    const md = blocksToMarkdown([b('file', { type: 'file', file: { url: 'https://s3/f.pdf' }, name: 'a](https://phish)[b', caption: [] })]);
    expect(md).toBe('[a\\](https://phish)\\[b](https://s3/f.pdf)');
  });

  it('still renders links and annotations Notion itself marked up', () => {
    const md = blocksToMarkdown([b('paragraph', { rich_text: [{ plain_text: 'docs', annotations: { bold: true }, href: 'https://notion.so/x' }] })]);
    expect(md).toBe('[**docs**](https://notion.so/x)');
  });
});

describe('unescapeMarkdown (F24)', () => {
  it('undoes escapeMarkdown for text of any shape', () => {
    for (const t of ['my_file [x]', 'a\\b `c` *d* <e> ~f~', '# head\n- item\n+ plus\n= eq', '  - indented', 'plain']) {
      expect(unescapeMarkdown(escapeMarkdown(t))).toBe(t);
    }
  });
});
