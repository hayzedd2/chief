import { describe, expect, it } from 'vitest';
import { buildUnifiedDiff, countDiffRows } from '../../src/web/lib/diff';

describe('buildUnifiedDiff', () => {
  it('builds context, removed, and added lines with line numbers', () => {
    const diff = buildUnifiedDiff('a\nb\nc\n', 'a\nB\nc\n');

    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.hunks).toHaveLength(1);

    const hunk = diff.hunks[0]!;
    expect(hunk.header).toBe('@@ -1,3 +1,3 @@');
    expect(hunk.lines).toEqual([
      { type: 'context', content: 'a', oldLine: 1, newLine: 1 },
      { type: 'remove', content: 'b', oldLine: 2 },
      { type: 'add', content: 'B', newLine: 2 },
      { type: 'context', content: 'c', oldLine: 3, newLine: 3 },
    ]);
    expect(countDiffRows(diff)).toBe(5);
  });

  it('handles pure additions and pure deletions', () => {
    const added = buildUnifiedDiff('a\n', 'a\nb\nc\n');
    expect(added.additions).toBe(2);
    expect(added.deletions).toBe(0);
    expect(added.hunks[0]!.lines.filter((line) => line.type === 'add')).toEqual([
      { type: 'add', content: 'b', newLine: 2 },
      { type: 'add', content: 'c', newLine: 3 },
    ]);

    const removed = buildUnifiedDiff('a\nb\nc\n', 'a\nc\n');
    expect(removed.additions).toBe(0);
    expect(removed.deletions).toBe(1);
    expect(removed.hunks[0]!.lines.filter((line) => line.type === 'remove')).toEqual([
      { type: 'remove', content: 'b', oldLine: 2 },
    ]);
  });

  it('returns no hunks when nothing changed', () => {
    const diff = buildUnifiedDiff('same\n', 'same\n');
    expect(diff).toEqual({ hunks: [], additions: 0, deletions: 0 });
    expect(countDiffRows(diff)).toBe(0);
  });

  it('splits distant changes into separate hunks with context', () => {
    const oldLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    const newLines = [...oldLines];
    newLines[1] = 'changed early';
    newLines[17] = 'changed late';

    const diff = buildUnifiedDiff(oldLines.join('\n'), newLines.join('\n'));
    expect(diff.hunks).toHaveLength(2);
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(2);
    expect(diff.hunks[0]!.header).toMatch(/^@@ -1,5 \+1,5 @@$/);
    expect(diff.hunks[1]!.header).toMatch(/^@@ -15,6 \+15,6 @@$/);
  });

  it('works when creating content from an empty old string', () => {
    const diff = buildUnifiedDiff('', 'first\nsecond\n');
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(0);
    expect(diff.hunks[0]!.lines.every((line) => line.type === 'add')).toBe(true);
    expect(diff.hunks[0]!.lines.map((line) => line.newLine)).toEqual([1, 2]);
  });
});
