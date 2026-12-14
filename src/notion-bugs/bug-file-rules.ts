import { BadRequestException } from '@nestjs/common';
import { NOTION_SINGLE_PART_MAX_BYTES } from './notion-bug-schema';

export const BLOCKED_EXTENSIONS: readonly string[] = Object.freeze(['.exe', '.bat', '.cmd', '.sh', '.msi', '.dmg', '.app', '.js', '.jar', '.scr']);
export const MAX_REPORT_FILES = 10;
export const MAX_COMMENT_FILES = 3;

export function effectiveMaxBytes(workspaceLimit?: number | null): number {
  return typeof workspaceLimit === 'number' && workspaceLimit > 0 ? Math.min(NOTION_SINGLE_PART_MAX_BYTES, workspaceLimit) : NOTION_SINGLE_PART_MAX_BYTES;
}

const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;

export function fileProblem(file: { filename: string; size: number }, maxBytes: number): string | null {
  const name = String(file.filename ?? '');
  // Windows ignores trailing dots and spaces, so "x.exe." is still x.exe.
  const bare = name.replace(/[.\s]+$/, '');
  const dot = bare.lastIndexOf('.');
  const ext = dot >= 0 ? bare.slice(dot).toLowerCase() : '';
  if (BLOCKED_EXTENSIONS.includes(ext)) return `${name}: ${ext} files are not allowed.`;
  if (!(file.size > 0)) return `${name} is empty.`;
  if (file.size > maxBytes) return `${name} is larger than ${mb(maxBytes)}.`;
  return null;
}

export function assertBugFiles(files: { filename: string; size: number }[], opts: { maxCount: number; maxBytes: number }): void {
  if (files.length > opts.maxCount) throw new BadRequestException(`At most ${opts.maxCount} files.`);
  const problems = files.map((f) => fileProblem(f, opts.maxBytes)).filter((p): p is string => !!p);
  if (problems.length) throw new BadRequestException(problems.join(' '));
}
