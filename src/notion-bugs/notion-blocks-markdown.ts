import { DETAIL_HEADINGS, DetailKey, EMPTY_DETAIL_PLACEHOLDER } from './notion-bug-schema';
import { richTextToPlain as plain } from './notion-bug.mapper';

export interface NotionBlock {
  id?: string;
  type: string;
  has_children?: boolean;
  children?: NotionBlock[];
  [k: string]: any;
}
export type DetailsShape = Partial<Record<DetailKey, string>>;

/**
 * Text a person wrote is text, not Markdown (F4, F18): neutralise the characters that make links,
 * images, emphasis, raw HTML, and a heading or list at the start of a line. Only the links and
 * annotations Notion itself marked up are rendered as Markdown.
 */
export function escapeMarkdown(s: string): string {
  return String(s)
    .replace(/[\\`*_[\]<>~]/g, '\\$&')
    .replace(/^([ \t]*)([#+=-])/gm, '$1\\$2');
}

/** The inverse of escapeMarkdown, for plain-text fields (BugItem.summary) read back from escaped Markdown. */
export function unescapeMarkdown(s: string): string {
  return String(s).replace(/\\([\\`*_[\]<>~#+=-])/g, '$1');
}

export function richTextToMarkdown(rt: any[] = []): string {
  return rt
    .map((t) => {
      const raw: string = t?.plain_text ?? t?.text?.content ?? '';
      if (!raw) return '';
      const a = t?.annotations ?? {};
      let s = a.code ? raw : escapeMarkdown(raw);
      if (a.code) {
        const longest = Math.max(0, ...(raw.match(/`+/g) ?? []).map((r) => r.length));
        const fence = '`'.repeat(longest + 1);
        s = longest ? `${fence} ${raw} ${fence}` : `${fence}${raw}${fence}`;
      }
      if (a.bold) s = `**${s}**`;
      if (a.italic) s = `_${s}_`;
      if (a.strikethrough) s = `~~${s}~~`;
      const href = t?.href ?? t?.text?.link?.url;
      if (href) s = `[${s}](${String(href).replace(/\)/g, '%29')})`;
      return s;
    })
    .join('');
}

const LIST_TYPES = ['bulleted_list_item', 'numbered_list_item', 'to_do'];
const fileUrl = (v: any): string | null => v?.file?.url ?? v?.external?.url ?? null;

/** Page body → Markdown for the drawer. Unknown block types become a one-line placeholder (R8). */
export function blocksToMarkdown(blocks: NotionBlock[], depth = 0): string {
  const indent = '  '.repeat(depth);
  const out: string[] = [];
  let n = 0;
  for (const block of blocks ?? []) {
    const v = block[block.type] ?? {};
    const t = richTextToMarkdown(v.rich_text);
    n = block.type === 'numbered_list_item' ? n + 1 : 0;
    switch (block.type) {
      case 'heading_1':
        out.push(`# ${t}`);
        break;
      case 'heading_2':
        out.push(`## ${t}`);
        break;
      case 'heading_3':
        out.push(`### ${t}`);
        break;
      case 'paragraph':
        if (t) out.push(t);
        break;
      case 'bulleted_list_item':
        out.push(`${indent}- ${t}`);
        break;
      case 'numbered_list_item':
        out.push(`${indent}${n}. ${t}`);
        break;
      case 'to_do':
        out.push(`${indent}- [${v.checked ? 'x' : ' '}] ${t}`);
        break;
      case 'code':
        out.push(`\`\`\`${v.language && v.language !== 'plain text' ? v.language : ''}\n${plain(v.rich_text)}\n\`\`\``);
        break;
      case 'quote':
        out.push(`> ${t.replace(/\n/g, '\n> ')}`);
        break;
      case 'callout':
        out.push(`> ${v.icon?.emoji ? `${v.icon.emoji} ` : ''}${t.replace(/\n/g, '\n> ')}`);
        break;
      case 'divider':
        out.push('---');
        break;
      case 'image': {
        const url = fileUrl(v);
        out.push(url ? `![${escapeMarkdown(plain(v.caption)) || 'image'}](${url})` : '_[image]_');
        break;
      }
      case 'file':
      case 'pdf':
      case 'video':
      case 'audio': {
        const url = fileUrl(v);
        const name = escapeMarkdown(v.name || plain(v.caption) || block.type);
        out.push(url ? `[${name}](${url})` : `_[${block.type}]_`);
        break;
      }
      default:
        out.push(`_[Unsupported Notion block: ${block.type}]_`);
    }
    if (block.children?.length) {
      const child = blocksToMarkdown(block.children, LIST_TYPES.includes(block.type) ? depth + 1 : depth);
      if (child) out.push(child);
    }
  }
  return out.join('\n\n');
}

const HEADING_TO_KEY: Record<string, DetailKey> = Object.fromEntries((Object.keys(DETAIL_HEADINGS) as DetailKey[]).map((k) => [DETAIL_HEADINGS[k].toLowerCase(), k])) as Record<string, DetailKey>;

/** The empty-field placeholder (A4), as written or as read back through escapeMarkdown. */
const isPlaceholder = (v: string): boolean => v === EMPTY_DETAIL_PLACEHOLDER || v === escapeMarkdown(EMPTY_DETAIL_PLACEHOLDER);

/** The `##` sections Canvas writes (R3), read back. Unknown headings (Environment, staff edits) are ignored. */
export function parseDetails(markdown: string): DetailsShape {
  const parts = String(markdown ?? '').split(/^## +(.+)$/m);
  const out: DetailsShape = {};
  for (let i = 1; i < parts.length; i += 2) {
    const key = HEADING_TO_KEY[parts[i].trim().toLowerCase()];
    const value = (parts[i + 1] ?? '').trim();
    if (key && value && !isPlaceholder(value) && out[key] === undefined) out[key] = value;
  }
  return out;
}
