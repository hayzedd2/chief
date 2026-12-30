import type { AgentEvent, PermissionDecision, PlanStep, QuestionEvent, UiEvent } from '../../events';

export type { AgentEvent, PermissionDecision, PlanStep, QuestionEvent, UiEvent };

/** Resolve a pending permission request. Rejects if the server rejects it. */
export type PermissionDecider = (
  id: string,
  decision: PermissionDecision,
) => Promise<void>;

/** Mirrors the core denial message so the UI can recognize denied tool results. */
export const DENIED_TOOL_OUTPUT = 'User denied this action.';

export type ToolStatus = 'running' | 'success' | 'error' | 'denied' | 'interrupted';
export type PermissionState = 'pending' | 'allowed' | 'denied';

export interface ToolPermission {
  state: PermissionState;
  preview: string;
  decision?: PermissionDecision;
}

export interface ToolResult {
  ok: boolean;
  output: string;
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
  status: ToolStatus;
  result: ToolResult | null;
  permission: ToolPermission | null;
}

export type ShellStatus = 'running' | 'finished' | 'failed' | 'stopped';
export type ShellStopReason = 'manual' | 'timeout' | 'abort' | 'shutdown';

export interface ShellInfo {
  id: string;
  command: string;
  pid: number | null;
  startedAt: string;
  endedAt: string | null;
  status: ShellStatus;
  exitCode: number | null;
  exitSignal?: string | null;
  background: boolean;
  detached: boolean;
  sessionId?: string;
  callId?: string;
  stopReason?: ShellStopReason;
  output: string;
  totalChars: number;
  droppedChars: number;
}

export interface ShellNotice {
  id: string;
  command: string;
  status: 'finished' | 'failed' | 'stopped';
  exitCode: number | null;
}

/** Text for the status line shown beneath the transcript when a shell ends. */
export function shellNoticeLabel(notice: ShellNotice): string {
  if (notice.status === 'stopped') return `Shell stopped: ${notice.command}`;
  if (notice.status === 'failed') {
    const code = notice.exitCode !== null ? ` (exit ${notice.exitCode})` : '';
    return `Shell failed${code}: ${notice.command}`;
  }
  return `Shell finished: ${notice.command}`;
}

export interface UserDisplayItem {
  type: 'user';
  id: string;
  text: string;
}

export interface ThinkingDisplayItem {
  type: 'thinking';
  id: string;
  text: string;
  durationMs?: number;
  /** True while thinking_delta text is still arriving. */
  streaming?: boolean;
}

export interface AssistantDisplayItem {
  type: 'assistant';
  id: string;
  text: string;
  durationMs?: number;
  tokensPerSecond?: number;
  /** True while assistant_delta text is still arriving. */
  streaming?: boolean;
}

export interface ToolGroupDisplayItem {
  type: 'toolGroup';
  id: string;
  calls: ToolCall[];
}

export interface PlanDisplayItem {
  type: 'plan';
  id: string;
  steps: PlanStep[];
}

export interface QuestionDisplayItem {
  type: 'question';
  id: string;
  question: string;
  options: string[];
  descriptions?: string[];
}

export interface ErrorDisplayItem {
  type: 'error';
  id: string;
  message: string;
}

export interface DividerDisplayItem {
  type: 'divider';
  id: string;
  label: string;
}

export type DisplayItem =
  | UserDisplayItem
  | ThinkingDisplayItem
  | AssistantDisplayItem
  | PlanDisplayItem
  | QuestionDisplayItem
  | ToolGroupDisplayItem
  | ErrorDisplayItem
  | DividerDisplayItem;
