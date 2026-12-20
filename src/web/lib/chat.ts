import type { PermissionDecider, UiEvent } from './types';

export const DEFAULT_MODEL = 'qwen3.5:4b';

export interface ServerConfig {
  model: string;
  models: string[];
  workspace: string;
  workspaceName: string;
  projectRoot: string;
  projectName: string;
  think: boolean;
  active: boolean;
  tokens: number;
  savedPermissions?: string[];
}

export interface ChatController {
  events: UiEvent[];
  active: boolean;
  model: string;
  models: string[];
  workspace: string;
  workspaceName: string;
  think: boolean;
  tokens: number;
  files: string[];
  savedPermissions: string[];
  serverError: string | null;
  connected: boolean;
  setModel(model: string): void;
  setThink(think: boolean): void;
  refreshFiles(): Promise<string[]>;
  send(text: string, attachments?: string[]): Promise<boolean>;
  stop(): Promise<void>;
  reset(): Promise<void>;
  decide: PermissionDecider;
  revokePermission(tool?: string): Promise<void>;
}
