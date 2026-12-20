import type { AgentEvent, PermissionDecision } from '../../events';

export type { AgentEvent, PermissionDecision };

/** Extra options attached to a permission decision. */
export interface PermissionDecisionOptions {
  /** Persist this tool approval to disk so future sessions do not ask again. */
  remember?: boolean;
}

/** Resolve a pending permission request. Rejects if the server rejects it. */
export type PermissionDecider = (
  id: string,
  decision: PermissionDecision,
  options?: PermissionDecisionOptions,
) => Promise<void>;

/** Mirrors the core denial message so the UI can recognize denied tool results. */
export const DENIED_TOOL_OUTPUT = 'User denied this action.';

export interface PermissionDecisionEvent {
  type: 'permission_decision';
  id: string;
  decision: PermissionDecision;
}

export interface InterruptedEvent {
  type: 'interrupted';
}

export interface UsageEvent {
  type: 'usage';
  promptTokens: number;
  evalTokens: number;
  totalTokens: number;
}

export type UiEvent = AgentEvent | PermissionDecisionEvent | InterruptedEvent | UsageEvent;

export type ToolStatus = 'running' | 'success' | 'error' | 'denied';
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

export interface UserDisplayItem {
  type: 'user';
  id: string;
  text: string;
}

export interface AssistantDisplayItem {
  type: 'assistant';
  id: string;
  text: string;
}

export interface ToolGroupDisplayItem {
  type: 'toolGroup';
  id: string;
  calls: ToolCall[];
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
  | AssistantDisplayItem
  | ToolGroupDisplayItem
  | ErrorDisplayItem
  | DividerDisplayItem;
