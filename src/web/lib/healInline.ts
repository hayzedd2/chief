/**
 * Inline Markdown healing for the trailing, still-streaming block.
 *
 * Completed blocks are never passed through this function. It only makes the
 * partially received inline syntax safe to render:
 *  - holds back marker runs that are still growing at the very end;
 *  - closes unmatched `**`, `*`, `__`, `_`, `~~`, and inline backtick runs;
 *  - leaves literal markers in paths, identifiers, math, and bullets alone;
 *  - renders only the label of an incomplete `[label](url` link;
 *  - hides an incomplete image from `![` until its syntax is complete;
 *  - never changes the contents of completed code spans or fenced code.
 */

interface DelimiterToken {
  char: string;
  remaining: number;
}

const MARKER_CHARS = new Set(['*', '_', '~', '`']);

function isWhitespace(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

function isPunctuation(ch: string | undefined): boolean {
  if (ch === undefined || ch === '') return false;
  return /[\p{P}\p{S}]/u.test(ch);
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** Find the closing bracket of an inline label, respecting nesting. */
function findClosingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Find the closing paren of `(destination "title")`, respecting nesting. */
function findClosingParen(text: string, openIndex: number): number {
  let depth = 1;
  let quote: '"' | "'" | null = null;
  for (let i = openIndex + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    const prev = i > openIndex + 1 ? text[i - 1] : '(';
    if ((ch === '"' || ch === "'") && (prev === '(' || /\s/.test(prev ?? ''))) {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingBacktickRun(text: string, start: number, runLength: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] !== '`') {
      i += 1;
      continue;
    }
    let end = i;
    while (end < text.length && text[end] === '`') end += 1;
    if (end - i === runLength) return end;
    i = end;
  }
  return -1;
}

type ImageScan =
  | { kind: 'complete'; end: number }
  | { kind: 'incomplete' }
  | { kind: 'not-image' };

function scanImage(text: string, start: number): ImageScan {
  if (text[start] !== '!' || text[start + 1] !== '[') return { kind: 'not-image' };
  const labelEnd = findClosingBracket(text, start + 1);
  if (labelEnd === -1) return { kind: 'incomplete' };
  const after = labelEnd + 1;
  if (after >= text.length) return { kind: 'incomplete' };
  const next = text[after];
  if (next !== '(') return { kind: 'not-image' };
  const close = findClosingParen(text, after);
  if (close === -1) return { kind: 'incomplete' };
  return { kind: 'complete', end: close + 1 };
}

function isFenceLine(text: string): { char: string; length: number } | null {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(text);
  if (!match) return null;
  const run = match[1]!;
  const info = match[2] ?? '';
  if (run[0] === '`' && info.includes('`')) return null;
  return { char: run[0]!, length: run.length };
}

function isClosingFenceLine(
  text: string,
  fence: { char: string; length: number },
): boolean {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(text);
  if (!match) return false;
  const run = match[1]!;
  return run[0] === fence.char && run.length >= fence.length;
}

function healInlineSegment(segment: string): string {
  if (segment === '') return '';

  // Backtick runs that close a code span. When stripping trailing delimiters
  // backwards, stop after such a closing run so markers inside a code span
  // (for example "`**not bold**`") are not mistaken for trailing delimiters.
  const closingBacktickRuns = new Set<number>();
  let openRun: { length: number } | null = null;
  for (let p = 0; p < segment.length; ) {
    if (segment[p] === '`' && !isEscaped(segment, p)) {
      let q = p;
      while (q < segment.length && segment[q] === '`') q += 1;
      const length = q - p;
      if (!openRun) {
        openRun = { length };
      } else if (length === openRun.length) {
        closingBacktickRuns.add(p);
        openRun = null;
      }
      p = q;
      continue;
    }
    p += 1;
  }

  let bodyEnd = segment.length;
  while (bodyEnd > 0) {
    const ch = segment[bodyEnd - 1]!;
    if (MARKER_CHARS.has(ch)) {
      if (ch === '`') {
        let runStart = bodyEnd - 1;
        while (runStart > 0 && segment[runStart - 1] === '`') runStart -= 1;
        if (isEscaped(segment, runStart)) break;
        const closedCodeSpan = closingBacktickRuns.has(runStart);
        bodyEnd = runStart;
        if (closedCodeSpan) break;
        continue;
      }
      if (isEscaped(segment, bodyEnd - 1)) break;
      bodyEnd -= 1;
      continue;
    }
    break;
  }
  const body = segment.slice(0, bodyEnd);

  const out: string[] = [];
  const stack: DelimiterToken[] = [];
  let i = 0;

  const finish = (): string => {
    if (stack.length === 0) return out.join('');
    let closers = '';
    for (let s = stack.length - 1; s >= 0; s -= 1) {
      const token = stack[s]!;
      if (token.remaining > 0) closers += token.char.repeat(token.remaining);
    }
    if (!closers) return out.join('');
    let content = out.join('');
    const top = stack[stack.length - 1]!;
    // Emphasis delimiters cannot close after trailing whitespace. Keep the
    // whitespace visible by placing the auto-closers just before it. (A code
    // span's backtick closer may follow whitespace, and must keep that content
    // inside the code span.)
    const trailing = /(\s+)$/.exec(content);
    if (trailing && top.char !== '`') {
      const ws = trailing[1]!;
      content = content.slice(0, content.length - ws.length) + closers + ws;
    } else {
      content += closers;
    }
    return content;
  };

  while (i < body.length) {
    const ch = body[i]!;

    if (ch === '\\') {
      out.push(body.slice(i, Math.min(body.length, i + 2)));
      i += 2;
      continue;
    }

    if (ch === '`') {
      let runEnd = i;
      while (runEnd < body.length && body[runEnd] === '`') runEnd += 1;
      const runLength = runEnd - i;
      const close = findClosingBacktickRun(body, runEnd, runLength);
      if (close !== -1) {
        // Completed code span: copy verbatim and never inspect its content.
        out.push(body.slice(i, close));
        i = close;
        continue;
      }
      // Unclosed code span: everything left is code content; close it at the
      // end so no raw delimiters remain visible.
      out.push(body.slice(i));
      stack.push({ char: '`', remaining: runLength });
      i = body.length;
      break;
    }

    if (ch === '!' && body[i + 1] === '[') {
      const image = scanImage(body, i);
      if (image.kind === 'complete') {
        out.push(body.slice(i, image.end));
        i = image.end;
        continue;
      }
      if (image.kind === 'incomplete') {
        i = body.length;
        break;
      }
      // Not actually an image; let the `!` and following `[` scan normally.
    }

    if (ch === '[') {
      const labelEnd = findClosingBracket(body, i);
      if (labelEnd !== -1 && body[labelEnd + 1] === '(') {
        const close = findClosingParen(body, labelEnd + 1);
        if (close !== -1) {
          out.push(body.slice(i, close + 1));
          i = close + 1;
          continue;
        }
        // Incomplete link: keep only the label (healed on its own).
        out.push(healInlineSegment(body.slice(i + 1, labelEnd)));
        i = body.length;
        break;
      }
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      let runEnd = i;
      while (runEnd < body.length && body[runEnd] === ch) runEnd += 1;
      const runLength = runEnd - i;
      const prev = i > 0 ? body[i - 1] : undefined;
      const next = runEnd < body.length ? body[runEnd] : undefined;
      const prevWs = isWhitespace(prev);
      const nextWs = isWhitespace(next);
      const prevPunct = !prevWs && isPunctuation(prev);
      const nextPunct = !nextWs && isPunctuation(next);

      let canOpen = false;
      let canClose = false;
      const punctuationOnBothSides = prevPunct && nextPunct;

      if (ch === '~') {
        // Only `~~` is treated as a delimiter; a single tilde stays literal.
        if (runLength >= 2) {
          const left = !nextWs && (!nextPunct || prevWs || prevPunct);
          const right = !prevWs && (!prevPunct || nextWs || nextPunct);
          canOpen = left;
          canClose = right;
        }
      } else {
        const left = !nextWs && (!nextPunct || prevWs || prevPunct);
        const right = !prevWs && (!prevPunct || nextWs || nextPunct);
        if (ch === '_') {
          canOpen = left && (!right || prevPunct);
          canClose = right && (!left || nextPunct);
        } else {
          canOpen = left;
          canClose = right;
        }
      }

      if (punctuationOnBothSides) {
        canOpen = false;
        canClose = false;
      }

      if (canClose) {
        let closeRemaining = runLength;
        while (closeRemaining > 0) {
          let openerIndex = -1;
          for (let s = stack.length - 1; s >= 0; s -= 1) {
            if (stack[s]!.char === ch && stack[s]!.remaining > 0) {
              openerIndex = s;
              break;
            }
          }
          if (openerIndex === -1) break;
          const opener = stack[openerIndex]!;
          const used = Math.min(opener.remaining, closeRemaining);
          opener.remaining -= used;
          closeRemaining -= used;
          if (opener.remaining === 0) stack.splice(openerIndex, 1);
        }
        if (closeRemaining > 0 && canOpen) {
          stack.push({ char: ch, remaining: closeRemaining });
        }
      } else if (canOpen) {
        stack.push({ char: ch, remaining: runLength });
      }

      out.push(body.slice(i, runEnd));
      i = runEnd;
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return finish();
}

function healInlineText(text: string): string {
  // Fenced code inside an otherwise open block (for example a fence nested in
  // a list item) is copied verbatim once closed and held back while open.
  const lines = text.split('\n');
  const outLines: string[] = [];
  let buffer: string[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    const healed = healInlineSegment(buffer.join('\n'));
    if (healed !== '') outLines.push(...healed.split('\n'));
    buffer = [];
  };

  let i = 0;
  while (i < lines.length) {
    const fence = isFenceLine(lines[i]!);
    if (!fence) {
      buffer.push(lines[i]!);
      i += 1;
      continue;
    }

    flushBuffer();
    let closeIndex = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (isClosingFenceLine(lines[j]!, fence)) {
        closeIndex = j;
        break;
      }
    }
    if (closeIndex === -1) {
      // Open fence: hide it and everything after it. (The buffer was already
      // flushed above, so it now lives in outLines.)
      return outLines.join('\n');
    }
    for (let j = i; j <= closeIndex; j += 1) outLines.push(lines[j]!);
    i = closeIndex + 1;
  }

  flushBuffer();
  return outLines.join('\n');
}

export function healInline(text: string): string {
  if (text === '') return '';
  return healInlineText(text);
}
