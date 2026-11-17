import { blocksToMarkdown, parseDetails } from './notion-blocks-markdown';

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
  it('returns nothing for a hand-written page', () => {
    expect(parseDetails('Just some text')).toEqual({});
  });
});
