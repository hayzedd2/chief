export type PermissionDecision = 'allow_once' | 'allow_always' | 'deny';

export type PlanStepStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanStep {
  step: string;
  status: PlanStepStatus;
}

/** User-visible plan created or updated by the model's update_plan tool. */
export interface PlanEvent {
  type: 'plan';
  /** Tool call id that produced this plan update. */
  id: string;
  steps: PlanStep[];
}

/** User-visible multiple-choice question from the model's ask_user tool. */
export interface QuestionEvent {
  type: 'question';
  /** Tool call id that produced the question. */
  id: string;
  question: string;
  options: string[];
  /** Optional descriptions aligned by index with `options`. */
  descriptions?: string[];
}

export interface UserMessageEvent {
  type: 'user_message';
  text: string;
}

export interface ThinkingDeltaEvent {
  type: 'thinking_delta';
  text: string;
}

export interface ThinkingEvent {
  type: 'thinking';
  text: string;
  durationMs?: number;
}

export interface AssistantTextEvent {
  type: 'assistant_text';
  text: string;
}

/** Streamed chunk of assistant text, emitted live and never persisted. */
export interface AssistantDeltaEvent {
  type: 'assistant_delta';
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
  /** True when the call was repaired after an interrupted run. */
  interrupted?: boolean;
}

/** Tool result text persisted for calls left unfinished by an interrupted run. */
export const INTERRUPTED_TOOL_OUTPUT = 'Tool call was interrupted before completion.';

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
  /** Total model runtime in milliseconds, when reported by Ollama. */
  durationMs?: number;
  /** Generation speed in tokens per second, when reported by Ollama. */
  tokensPerSecond?: number;
}

export type AgentEvent =
  | UserMessageEvent
  | ThinkingDeltaEvent
  | ThinkingEvent
  | AssistantTextEvent
  | AssistantDeltaEvent
  | PlanEvent
  | QuestionEvent
  | ToolStartEvent
  | PermissionRequestEvent
  | ToolResultEvent
  | CompactedEvent
  | UsageEvent
  | ErrorEvent
  | DoneEvent;

export type UiEvent =
  | AgentEvent
  | PermissionDecisionEvent
  | InterruptedEvent
  | UsageEvent;
