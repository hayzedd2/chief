/** Client-side streaming timing instrumentation, enabled by ?streamdebug=1. */

export type StreamDebugKind = 'text' | 'thinking';

export interface ServerStreamTiming {
  seq: number;
  ollamaAt: number;
  sseAt: number;
}

export interface StreamDebugRecord {
  seq?: number;
  kind: StreamDebugKind;
  chars: number;
  ollamaAt?: number;
  sseAt?: number;
  browserAt: number;
  domAt?: number;
  commitId?: number;
  chunksInCommit?: number;
  renders?: Record<string, number>;
}

export interface PercentileStats {
  count: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
}

export interface StreamDebugSummary {
  enabled: boolean;
  chunks: number;
  textChunks: number;
  thinkingChunks: number;
  commits: number;
  chunksPerCommit: number;
  rendersPerCommit: number;
  rendersPerChunk: number;
  renderTotals: Record<string, number>;
  rendersPerCommitByComponent: Record<string, number>;
  rendersPerChunkByComponent: Record<string, number>;
  hops: {
    ollamaToSse: PercentileStats | null;
    sseToBrowser: PercentileStats | null;
    browserToDom: PercentileStats | null;
    ollamaToDom: PercentileStats | null;
  };
}

interface CommitLogEntry {
  at: number;
  chunks: number;
  renders: Record<string, number>;
}

interface NetworkReadEntry {
  at: number;
  bytes: number;
}

function detectEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('streamdebug') === '1';
  } catch {
    return false;
  }
}

export const STREAM_DEBUG_ENABLED = detectEnabled();

const records: StreamDebugRecord[] = [];
const pendingCommit: StreamDebugRecord[] = [];
const commitLog: CommitLogEntry[] = [];
const networkReads: NetworkReadEntry[] = [];
const renderCounts: Record<string, number> = {};

let finishRequested = false;
let summaryLogged = false;
let finishTimer: number | null = null;

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const rank = (sorted.length - 1) * p;
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower]!;
  const weight = rank - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

function stats(values: number[]): PercentileStats | null {
  if (values.length === 0) return null;
  const p50 = percentile(values, 0.5);
  const p95 = percentile(values, 0.95);
  if (p50 === null || p95 === null) return null;
  return {
    count: values.length,
    p50,
    p95,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

function hopStats(values: Array<number | undefined>): PercentileStats | null {
  return stats(
    values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)),
  );
}

function resetRenderCounts(): Record<string, number> {
  const snapshot = { ...renderCounts };
  for (const key of Object.keys(renderCounts)) delete renderCounts[key];
  return snapshot;
}

export function computeStreamDebugSummary(): StreamDebugSummary {
  const textChunks = records.filter((record) => record.kind === 'text').length;
  const thinkingChunks = records.filter((record) => record.kind === 'thinking').length;
  const totalRendersByComponent: Record<string, number> = {};
  let totalRenders = 0;
  for (const entry of commitLog) {
    for (const [name, count] of Object.entries(entry.renders)) {
      totalRendersByComponent[name] = (totalRendersByComponent[name] ?? 0) + count;
      totalRenders += count;
    }
  }
  const rendersPerCommitByComponent: Record<string, number> = {};
  const rendersPerChunkByComponent: Record<string, number> = {};
  for (const [name, count] of Object.entries(totalRendersByComponent)) {
    rendersPerCommitByComponent[name] = commitLog.length > 0 ? count / commitLog.length : 0;
    rendersPerChunkByComponent[name] = records.length > 0 ? count / records.length : 0;
  }
  return {
    enabled: STREAM_DEBUG_ENABLED,
    chunks: records.length,
    textChunks,
    thinkingChunks,
    commits: commitLog.length,
    chunksPerCommit: commitLog.length > 0 ? records.length / commitLog.length : 0,
    rendersPerCommit: commitLog.length > 0 ? totalRenders / commitLog.length : 0,
    rendersPerChunk: records.length > 0 ? totalRenders / records.length : 0,
    renderTotals: totalRendersByComponent,
    rendersPerCommitByComponent,
    rendersPerChunkByComponent,
    hops: {
      ollamaToSse: hopStats(
        records.map((record) =>
          typeof record.ollamaAt === 'number' && typeof record.sseAt === 'number'
            ? record.sseAt - record.ollamaAt
            : undefined,
        ),
      ),
      sseToBrowser: hopStats(
        records.map((record) =>
          typeof record.sseAt === 'number' ? record.browserAt - record.sseAt : undefined,
        ),
      ),
      browserToDom: hopStats(
        records.map((record) =>
          typeof record.domAt === 'number' ? record.domAt - record.browserAt : undefined,
        ),
      ),
      ollamaToDom: hopStats(
        records.map((record) =>
          typeof record.ollamaAt === 'number' && typeof record.domAt === 'number'
            ? record.domAt - record.ollamaAt
            : undefined,
        ),
      ),
    },
  };
}

function maybeLogSummary(): void {
  if (!finishRequested || summaryLogged) return;
  if (pendingCommit.length > 0) return;
  summaryLogged = true;
  if (finishTimer !== null) {
    window.clearTimeout(finishTimer);
    finishTimer = null;
  }
  const summary = computeStreamDebugSummary();
  if (STREAM_DEBUG_ENABLED) {
    console.log(`[chief:stream] summary ${JSON.stringify(summary)}`);
  }
}

export function startStreamDebugRun(): void {
  if (!STREAM_DEBUG_ENABLED) return;
  records.length = 0;
  pendingCommit.length = 0;
  commitLog.length = 0;
  networkReads.length = 0;
  resetRenderCounts();
  finishRequested = false;
  summaryLogged = false;
  if (finishTimer !== null) {
    window.clearTimeout(finishTimer);
    finishTimer = null;
  }
}

export function noteStreamDebugRender(component: string): void {
  if (!STREAM_DEBUG_ENABLED) return;
  renderCounts[component] = (renderCounts[component] ?? 0) + 1;
}

export function noteStreamDebugNetworkRead(bytes: number, at: number): void {
  if (!STREAM_DEBUG_ENABLED) return;
  networkReads.push({ at, bytes });
}

export function parseServerStreamTiming(line: string): ServerStreamTiming | null {
  if (!line.startsWith(':chief-t ')) return null;
  try {
    const parsed = JSON.parse(line.slice(':chief-t '.length)) as Partial<ServerStreamTiming>;
    if (
      typeof parsed.seq === 'number' &&
      typeof parsed.ollamaAt === 'number' &&
      typeof parsed.sseAt === 'number'
    ) {
      return { seq: parsed.seq, ollamaAt: parsed.ollamaAt, sseAt: parsed.sseAt };
    }
  } catch {
    // Ignore malformed debug comments.
  }
  return null;
}

export function recordBrowserStreamChunk(
  kind: StreamDebugKind,
  chars: number,
  timing: ServerStreamTiming | null,
  browserAt: number,
): StreamDebugRecord | null {
  if (!STREAM_DEBUG_ENABLED) return null;
  const record: StreamDebugRecord = {
    ...(timing ? { seq: timing.seq, ollamaAt: timing.ollamaAt, sseAt: timing.sseAt } : {}),
    kind,
    chars,
    browserAt,
  };
  records.push(record);
  return record;
}

export function expectStreamDebugCommit(batch: StreamDebugRecord[]): void {
  if (!STREAM_DEBUG_ENABLED || batch.length === 0) return;
  pendingCommit.push(...batch);
}

/** Call from a layout effect after React mutates the DOM. */
export function commitStreamDebugDom(): void {
  if (!STREAM_DEBUG_ENABLED) return;
  const at = Date.now();
  const renders = resetRenderCounts();
  if (pendingCommit.length === 0) {
    maybeLogSummary();
    return;
  }
  const batch = pendingCommit.splice(0);
  const commitId = commitLog.length + 1;
  commitLog.push({ at, chunks: batch.length, renders });
  for (const record of batch) {
    record.domAt = at;
    record.commitId = commitId;
    record.chunksInCommit = batch.length;
    record.renders = renders;
    const detail = {
      seq: record.seq ?? null,
      kind: record.kind,
      chars: record.chars,
      ollamaAt: record.ollamaAt ?? null,
      sseAt: record.sseAt ?? null,
      browserAt: record.browserAt,
      domAt: at,
      ollamaToSse:
        typeof record.ollamaAt === 'number' && typeof record.sseAt === 'number'
          ? record.sseAt - record.ollamaAt
          : null,
      sseToBrowser:
        typeof record.sseAt === 'number' ? record.browserAt - record.sseAt : null,
      browserToDom: at - record.browserAt,
      chunksInCommit: batch.length,
      renders,
    };
    console.log(`[chief:stream] chunk ${JSON.stringify(detail)}`);
  }
  maybeLogSummary();
}

export function finishStreamDebugRun(): void {
  if (!STREAM_DEBUG_ENABLED) return;
  finishRequested = true;
  maybeLogSummary();
  if (!summaryLogged) {
    // If a commit never lands after an error/abort, still publish what we have.
    finishTimer = window.setTimeout(() => {
      finishTimer = null;
      if (!summaryLogged) {
        pendingCommit.length = 0;
        maybeLogSummary();
      }
    }, 500);
  }
}

if (STREAM_DEBUG_ENABLED && typeof window !== 'undefined') {
  (
    window as unknown as {
      __chiefStreamDebug?: {
        records: StreamDebugRecord[];
        commits: CommitLogEntry[];
        networkReads: NetworkReadEntry[];
        summary: () => StreamDebugSummary;
      };
    }
  ).__chiefStreamDebug = {
    records,
    commits: commitLog,
    networkReads,
    summary: computeStreamDebugSummary,
  };
}
