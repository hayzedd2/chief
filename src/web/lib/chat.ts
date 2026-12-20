import type { PermissionDecider, UiEvent } from './types';

export const DEFAULT_MODEL = 'qwen3.5:4b';

export interface ServerConfig {
  model: string;
  models: string[];
  projectRoot: string;
  projectName: string;
  think: boolean;
  active: boolean;
  tokens: number;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  directories: Array<{ name: string; path: string }>;
}

export interface SwitchProjectResult {
  ok: boolean;
  error?: string;
  projectRoot?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface SessionDetail extends SessionSummary {
  created_at?: string;
  project_root?: string;
  events: UiEvent[];
}

export interface ChatController {
  events: UiEvent[];
  active: boolean;
  model: string;
  models: string[];
  projectRoot: string;
  projectName: string;
  think: boolean;
  tokens: number;
  files: string[];
  sessions: SessionSummary[];
  currentSessionId: string | null;
  serverError: string | null;
  connected: boolean;
  setModel(model: string): void;
  setThink(think: boolean): void;
  refreshFiles(): Promise<string[]>;
  refreshSessions(): Promise<void>;
  switchProject(path: string): Promise<SwitchProjectResult>;
  send(text: string, attachments?: string[]): Promise<boolean>;
  stop(): Promise<void>;
  newChat(): void;
  openSession(id: string): Promise<void>;
  deleteSession(id: string): Promise<boolean>;
  decide: PermissionDecider;
}
