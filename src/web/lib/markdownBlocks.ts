/**
 * Fence-aware top-level Markdown splitting for streaming responses.
 *
 * The splitter is deliberately conservative: a block is only returned in
 * `completed` once appending more text cannot change its rendering. The final
 * (still changing) block is returned separately so callers can heal or hold it
 * back. Calling this for every prefix of a document must never move a block
 * back out of `completed`.
 */

export type OpenBlockKind = 'text' | 'fence' | 'table';

export interface OpenMarkdownBlock {
  /** Raw Markdown source of the trailing block currently being streamed. */
  source: string;
  kind: OpenBlockKind;
  /** First token of an open fence's info string (empty when absent). */
  language: string;
}

export interface SplitMarkdownResult {
  /** Stable top-level blocks, trimmed of surrounding blank lines. */
  completed: string[];
  /** Trailing block that is still changing, or null when all blocks settled. */
  open: OpenMarkdownBlock | null;
}

interface SourceLine {
  text: string;
  /** True when a newline terminates this line in the source. */
  complete: boolean;
}

function toLines(text: string): SourceLine[] {
  if (text === '') return [];
  const endsWithNewline = text.endsWith('\n');
  const parts = text.split('\n');
  if (endsWithNewline) parts.pop();
  return parts.map((line, index) => ({
    text: line,
    complete: index < parts.length - 1 || endsWithNewline,
  }));
}

function isBlank(text: string): boolean {
  return /^[ \t]*$/.test(text);
}

function indentWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

function trimBlankEdges(lines: SourceLine[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start]!.text)) start += 1;
  while (end > start && isBlank(lines[end - 1]!.text)) end -= 1;
  return lines
    .slice(start, end)
    .map((line) => line.text)
    .join('\n');
}

function joinLines(lines: SourceLine[], start: number, end: number): string {
  return trimBlankEdges(lines.slice(start, end));
}

interface FenceInfo {
  char: '`' | '~';
  length: number;
  language: string;
}

function parseFenceOpen(text: string): FenceInfo | null {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(text);
  if (!match) return null;
  const run = match[2]!;
  const info = match[3] ?? '';
  const char = run[0] as '`' | '~';
  if (char === '`' && info.includes('`')) return null;
  const language = info.trim().split(/\s+/)[0] ?? '';
  return { char, length: run.length, language };
}

function isFenceClose(text: string, fence: FenceInfo): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
  if (!match) return false;
  const run = match[1]!;
  return run[0] === fence.char && run.length >= fence.length;
}

function isThematicBreak(text: string): boolean {
  const compact = text.replace(/^ {0,3}/, '').replace(/[ \t]+/g, '');
  if (compact.length < 3) return false;
  return /^(?:\*{3,}|-{3,}|_{3,})$/.test(compact);
}

function isAtxHeading(text: string): boolean {
  return /^ {0,3}#{1,6}(?:[ \t]|$)/.test(text);
}

/** A heading line definite enough to interrupt an open paragraph. */
function interruptsParagraphAsHeading(line: SourceLine): boolean {
  if (/^ {0,3}#{1,6}[ \t]/.test(line.text)) return true;
  return line.complete && /^ {0,3}#{1,6}$/.test(line.text);
}

function isSetextUnderline(text: string): boolean {
  return /^ {0,3}(?:=+|-+)[ \t]*$/.test(text);
}

function isBlockquoteStart(text: string): boolean {
  return /^ {0,3}>/.test(text);
}

function isBulletMarker(text: string): boolean {
  return /^ {0,3}[-+*](?:[ \t]+|$)/.test(text);
}

function isOrderedMarker(text: string): boolean {
  return /^ {0,3}\d{1,9}[.)](?:[ \t]+|$)/.test(text);
}

function isListMarker(text: string): boolean {
  return isBulletMarker(text) || isOrderedMarker(text);
}

/** Bullets / top-level ordered lists that may interrupt a paragraph. */
function interruptsParagraphAsList(text: string): boolean {
  if (/^ {0,3}[-+*][ \t]+\S/.test(text)) return true;
  return /^ {0,3}1[.)][ \t]+\S/.test(text);
}

function hasUnescapedPipe(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '|') return true;
  }
  return false;
}

/** Split a GFM table row into cells (leading/trailing pipes removed). */
function splitTableCells(text: string): string[] {
  let trimmed = text.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) {
    let backslashes = 0;
    for (let i = trimmed.length - 2; i >= 0 && trimmed[i] === '\\'; i -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '\\' && i + 1 < trimmed.length) {
      current += ch + trimmed[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseDelimiterRow(text: string): { cellCount: number } | null {
  if (!hasUnescapedPipe(text)) return null;
  // `- | -` is a bullet list item in GFM, not a delimiter row.
  if (isListMarker(text)) return null;
  const cells = splitTableCells(text);
  if (cells.length === 0) return null;
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
  }
  return { cellCount: cells.length };
}

/** Could this still-growing line become a table delimiter row? */
function isDelimiterPrefix(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return false;
  if (!/^[ \t|:\-]+$/.test(text)) return false;
  return trimmed.includes('-') || trimmed.includes('|') || trimmed.includes(':');
}

function startsTableCellTerminator(text: string): boolean {
  if (isAtxHeading(text)) return true;
  if (parseFenceOpen(text)) return true;
  if (isBlockquoteStart(text)) return true;
  if (isThematicBreak(text)) return true;
  if (isListMarker(text)) return true;
  return false;
}

type BlockScan =
  | {
      kind: 'closed';
      source: string;
      nextIndex: number;
    }
  | {
      kind: 'open';
      open: OpenMarkdownBlock;
    };

function scanFence(lines: SourceLine[], start: number, fence: FenceInfo): BlockScan {
  let closeIndex = -1;
  for (let j = start + 1; j < lines.length; j += 1) {
    const line = lines[j]!;
    if (line.complete && isFenceClose(line.text, fence)) {
      closeIndex = j;
      break;
    }
  }
  if (closeIndex !== -1) {
    return {
      kind: 'closed',
      source: joinLines(lines, start, closeIndex + 1),
      nextIndex: closeIndex + 1,
    };
  }
  return {
    kind: 'open',
    open: {
      source: joinLines(lines, start, lines.length),
      kind: 'fence',
      language: fence.language,
    },
  };
}

function scanTable(
  lines: SourceLine[],
  start: number,
  delimiterComplete: boolean,
): BlockScan {
  if (!delimiterComplete) {
    return {
      kind: 'open',
      open: {
        source: joinLines(lines, start, lines.length),
        kind: 'table',
        language: '',
      },
    };
  }
  let j = start + 2;
  while (j < lines.length) {
    const line = lines[j]!;
    if (isBlank(line.text)) {
      if (line.complete) {
        return {
          kind: 'closed',
          source: joinLines(lines, start, j),
          nextIndex: j + 1,
        };
      }
      break;
    }
    if (!line.complete) break;
    if (startsTableCellTerminator(line.text)) {
      return {
        kind: 'closed',
        source: joinLines(lines, start, j),
        nextIndex: j,
      };
    }
    // Any other non-blank line is a body row (GFM allows rows without pipes:
    // `Next` becomes a row with an empty second cell).
    j += 1;
  }
  return {
    kind: 'open',
    open: {
      source: joinLines(lines, start, lines.length),
      kind: 'table',
      language: '',
    },
  };
}

function tryTable(lines: SourceLine[], start: number): BlockScan | null {
  const header = lines[start];
  if (!header || isBlank(header.text) || !hasUnescapedPipe(header.text)) return null;
  const delimiter = lines[start + 1];
  if (!delimiter) return null;
  const headerCells = splitTableCells(header.text).length;
  if (headerCells < 1) return null;

  if (delimiter.complete) {
    const parsed = parseDelimiterRow(delimiter.text);
    if (!parsed || parsed.cellCount !== headerCells) return null;
    return scanTable(lines, start, true);
  }

  if (!isDelimiterPrefix(delimiter.text)) return null;
  return {
    kind: 'open',
    open: {
      source: joinLines(lines, start, lines.length),
      kind: 'table',
      language: '',
    },
  };
}

function scanBlockquote(lines: SourceLine[], start: number): BlockScan {
  let j = start + 1;
  while (j < lines.length) {
    const line = lines[j]!;
    if (isBlank(line.text)) {
      if (line.complete) {
        return {
          kind: 'closed',
          source: joinLines(lines, start, j),
          nextIndex: j + 1,
        };
      }
      break;
    }
    if (isBlockquoteStart(line.text)) {
      j += 1;
      continue;
    }
    // A new top-level block after an unquoted line ends the quote.
    if (
      interruptsParagraphAsHeading(line) ||
      parseFenceOpen(line.text) ||
      (line.complete && isThematicBreak(line.text)) ||
      interruptsParagraphAsList(line.text)
    ) {
      return {
        kind: 'closed',
        source: joinLines(lines, start, j),
        nextIndex: j,
      };
    }
    // Lazy continuation of the quote paragraph.
    j += 1;
  }
  return {
    kind: 'open',
    open: {
      source: joinLines(lines, start, lines.length),
      kind: 'text',
      language: '',
    },
  };
}

function scanList(lines: SourceLine[], start: number): BlockScan {
  let j = start + 1;
  let pendingBlanks = 0;

  while (j < lines.length) {
    const line = lines[j]!;
    if (isBlank(line.text)) {
      if (!line.complete) break;
      pendingBlanks += 1;
      j += 1;
      continue;
    }

    const indent = indentWidth(line.text);
    const continuesMarker = indent <= 3 && isListMarker(line.text);
    const indentedContinuation = indent >= 2;
    const exitingBlock =
      indent <= 1 &&
      (interruptsParagraphAsHeading(line) ||
        parseFenceOpen(line.text) !== null ||
        (line.complete && isThematicBreak(line.text)) ||
        isBlockquoteStart(line.text));

    if (pendingBlanks > 0) {
      if (continuesMarker || indentedContinuation) {
        // A new item or indented content continues the same list block.
      } else if (!line.complete && /^[ \t0-9*+-]/.test(line.text)) {
        // The partial line could still grow into a list marker or indented
        // continuation. Keep the list open so completed blocks never retract.
        break;
      } else {
        return {
          kind: 'closed',
          source: joinLines(lines, start, j - pendingBlanks),
          nextIndex: j,
        };
      }
    } else if (exitingBlock && indent <= 1) {
      return {
        kind: 'closed',
        source: joinLines(lines, start, j),
        nextIndex: j,
      };
    }

    pendingBlanks = 0;
    j += 1;
  }

  return {
    kind: 'open',
    open: {
      source: joinLines(lines, start, lines.length),
      kind: 'text',
      language: '',
    },
  };
}

function scanParagraph(
  lines: SourceLine[],
  start: number,
  completed: string[],
): BlockScan {
  let j = start + 1;
  while (j < lines.length) {
    const line = lines[j]!;

    if (isBlank(line.text)) {
      if (line.complete) {
        return {
          kind: 'closed',
          source: joinLines(lines, start, j),
          nextIndex: j + 1,
        };
      }
      return {
        kind: 'open',
        open: {
          source: joinLines(lines, start, lines.length),
          kind: 'text',
          language: '',
        },
      };
    }

    // Table delimiter row immediately after the previous paragraph line makes
    // that previous line a table header. Lines before it stay a paragraph.
    const previous = lines[j - 1]!;
    const headerCells = hasUnescapedPipe(previous.text)
      ? splitTableCells(previous.text).length
      : 0;
    if (headerCells > 0) {
      if (!line.complete && isDelimiterPrefix(line.text)) {
        // The delimiter line may still become invalid or a setext underline,
        // so hold back the whole candidate (do not commit a prefix paragraph
        // that would later have to be retracted).
        return {
          kind: 'open',
          open: {
            source: joinLines(lines, start, lines.length),
            kind: 'table',
            language: '',
          },
        };
      }
      if (
        line.complete &&
        parseDelimiterRow(line.text)?.cellCount === headerCells
      ) {
        const headerIndex = j - 1;
        const prefix = joinLines(lines, start, headerIndex);
        if (prefix) completed.push(prefix);
        if (headerIndex > start) {
          return { kind: 'closed', source: '', nextIndex: headerIndex };
        }
        // Defensive: the outer loop's tryTable normally handles a table at
        // the very start of a block.
        return scanTable(lines, start, true);
      }
    }

    if (line.complete && isSetextUnderline(line.text)) {
      return {
        kind: 'closed',
        source: joinLines(lines, start, j + 1),
        nextIndex: j + 1,
      };
    }

    if (
      interruptsParagraphAsHeading(line) ||
      parseFenceOpen(line.text) !== null ||
      isBlockquoteStart(line.text) ||
      interruptsParagraphAsList(line.text) ||
      (line.complete && isThematicBreak(line.text))
    ) {
      return {
        kind: 'closed',
        source: joinLines(lines, start, j),
        nextIndex: j,
      };
    }

    j += 1;
  }

  return {
    kind: 'open',
    open: {
      source: joinLines(lines, start, lines.length),
      kind: 'text',
      language: '',
    },
  };
}

export function splitMarkdownBlocks(text: string): SplitMarkdownResult {
  const lines = toLines(text);
  const completed: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (isBlank(line.text)) {
      i += 1;
      continue;
    }

    const fence = parseFenceOpen(line.text);
    if (fence) {
      const scan = scanFence(lines, i, fence);
      if (scan.kind === 'open') return { completed, open: scan.open };
      if (scan.source) completed.push(scan.source);
      i = scan.nextIndex;
      continue;
    }

    if (line.complete && isThematicBreak(line.text)) {
      completed.push(line.text.trim());
      i += 1;
      continue;
    }

    if (isAtxHeading(line.text)) {
      if (!line.complete) {
        return {
          completed,
          open: { source: line.text, kind: 'text', language: '' },
        };
      }
      completed.push(line.text);
      i += 1;
      continue;
    }

    if (isBlockquoteStart(line.text)) {
      const scan = scanBlockquote(lines, i);
      if (scan.kind === 'open') return { completed, open: scan.open };
      if (scan.source) completed.push(scan.source);
      i = scan.nextIndex;
      continue;
    }

    if (!isListMarker(line.text)) {
      const table = tryTable(lines, i);
      if (table) {
        if (table.kind === 'open') return { completed, open: table.open };
        if (table.source) completed.push(table.source);
        i = table.nextIndex;
        continue;
      }
    }

    if (isListMarker(line.text)) {
      const scan = scanList(lines, i);
      if (scan.kind === 'open') return { completed, open: scan.open };
      if (scan.source) completed.push(scan.source);
      i = scan.nextIndex;
      continue;
    }

    const scan = scanParagraph(lines, i, completed);
    if (scan.kind === 'open') return { completed, open: scan.open };
    if (scan.source) completed.push(scan.source);
    i = scan.nextIndex;
  }

  return { completed, open: null };
}
