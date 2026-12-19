import type { PermissionDecision, UiEvent } from './types';

export const DEFAULT_MODEL = 'qwen3.5:4b';

export interface ChatController {
  events: UiEvent[];
  active: boolean;
  model: string;
  isMock: boolean;
  /** Start a run. Draft text stays in the composer if the run is rejected. */
  send(text: string): void;
  /** Resolve a pending permission request; throws on failure. */
  decide(id: string, decision: PermissionDecision): Promise<void>;
}
