export type PermissionDecision = 'allow_once' | 'allow_always' | 'deny';

export interface UserMessageEvent {
  type: 'user_message';
  text: string;
}

export interface AssistantTextEvent {
  type: 'assistant_text';
  text: string;
}

export interface ToolStartEvent {
  type: 'tool_start';
  id: string;
  name: string;
  args: unknown;
}

export interface PermissionRequestEvent {
  type: 'permission_request';
  id: string;
  name: string;
  preview: string;
}

export interface ToolResultEvent {
  type: 'tool_result';
  id: string;
  ok: boolean;
  output: string;
}

export interface CompactedEvent {
  type: 'compacted';
}

export interface ErrorEvent {
  type: 'error';
  message: string;
}

export interface DoneEvent {
  type: 'done';
}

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

export type AgentEvent =
  | UserMessageEvent
  | AssistantTextEvent
  | ToolStartEvent
  | PermissionRequestEvent
  | ToolResultEvent
  | CompactedEvent
  | ErrorEvent
  | DoneEvent;

export type UiEvent =
  | AgentEvent
  | PermissionDecisionEvent
  | InterruptedEvent
  | UsageEvent;
