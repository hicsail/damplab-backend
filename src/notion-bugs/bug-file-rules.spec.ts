import { assertBugFiles, effectiveMaxBytes, fileProblem, MAX_COMMENT_FILES } from './bug-file-rules';

describe('bug file rules (server-side twin of the form)', () => {
  const MB = 1024 * 1024;
  it('caps the size at min(20 MB, workspace limit)', () => {
    expect(effectiveMaxBytes(5 * MB)).toBe(5 * MB);
    expect(effectiveMaxBytes(5000 * MB)).toBe(20 * MB);
    expect(effectiveMaxBytes(null)).toBe(20 * MB);
  });
  it('refuses executables and oversize files, case-insensitively', () => {
    expect(fileProblem({ filename: 'run.EXE', size: 10 }, MB)).toBe('run.EXE: .exe files are not allowed.');
    expect(fileProblem({ filename: 'notes.sh', size: 10 }, MB)).toMatch(/\.sh files are not allowed/);
    expect(fileProblem({ filename: 'big.png', size: 2 * MB }, MB)).toBe('big.png is larger than 1.0 MB.');
    expect(fileProblem({ filename: 'shot.png', size: 10 }, MB)).toBeNull();
    expect(fileProblem({ filename: 'data.json', size: 10 }, MB)).toBeNull();
  });
  it('is not fooled by a trailing dot or space after the extension (F6)', () => {
    for (const name of ['x.exe.', 'x.exe ', 'x.exe. .', 'x.EXE . ']) expect(fileProblem({ filename: name, size: 10 }, MB)).toMatch(/\.exe files are not allowed/);
    expect(fileProblem({ filename: 'notes.txt.', size: 10 }, MB)).toBeNull();
  });
  it('refuses too many files', () => {
    const four = Array.from({ length: 4 }, (_, i) => ({ filename: `f${i}.png`, size: 1 }));
    expect(() => assertBugFiles(four, { maxCount: MAX_COMMENT_FILES, maxBytes: MB })).toThrow('At most 3 files.');
    expect(() => assertBugFiles(four.slice(0, 3), { maxCount: MAX_COMMENT_FILES, maxBytes: MB })).not.toThrow();
  });
});
