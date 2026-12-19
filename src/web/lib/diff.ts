import { structuredPatch } from 'diff';

export type DiffLineType = 'context' | 'add' | 'remove';

export interface DiffLine {
  type: DiffLineType;
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface UnifiedDiff {
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}

/** Build a small unified diff model from the old and new text of an edit. */
export function buildUnifiedDiff(
  oldText: string,
  newText: string,
  context = 3,
): UnifiedDiff {
  const patch = structuredPatch('a', 'b', oldText, newText, undefined, undefined, {
    context,
  });

  let additions = 0;
  let deletions = 0;

  const hunks: DiffHunk[] = patch.hunks.map((hunk) => {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    const lines: DiffLine[] = [];

    for (const raw of hunk.lines) {
      const marker = raw.charAt(0);
      const content = raw.slice(1);

      if (marker === '+') {
        lines.push({ type: 'add', content, newLine });
        newLine += 1;
        additions += 1;
      } else if (marker === '-') {
        lines.push({ type: 'remove', content, oldLine });
        oldLine += 1;
        deletions += 1;
      } else if (marker === ' ') {
        lines.push({ type: 'context', content, oldLine, newLine });
        oldLine += 1;
        newLine += 1;
      }
      // Lines starting with "\" are "No newline at end of file" markers.
    }

    return {
      header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines,
    };
  });

  return { hunks, additions, deletions };
}

/** Count rendered diff rows (hunk headers + content lines) for UI sizing. */
export function countDiffRows(diff: UnifiedDiff): number {
  return diff.hunks.reduce((total, hunk) => total + hunk.lines.length + 1, 0);
}
