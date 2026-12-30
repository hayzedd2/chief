import type {
  NotificationPermissionState,
  NotificationPreferences,
} from './notifications';
import type {
  AppSettings,
  ServerStatus,
  UpdateSettingsResult,
} from './settings';
import type { PermissionDecider, ShellInfo, ShellNotice, UiEvent } from './types';

export const DEFAULT_MODEL = 'qwen3.5:4b';

export interface ServerConfig {
  model: string;
  models: string[];
  projectRoot: string;
  projectName: string;
  think: boolean;
  active: boolean;
  tokens: number;
  contextSize?: number;
  settings?: AppSettings;
}

export interface SwitchProjectResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  projectRoot?: string;
}

export type TitleStatus = 'pending' | 'done';

export interface SessionSummary {
  id: string;
  title: string;
  title_status: TitleStatus;
  updated_at: string;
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
  contextSize: number;
  files: string[];
  sessions: SessionSummary[];
  currentSessionId: string | null;
  serverError: string | null;
  connected: boolean;
  shells: ShellInfo[];
  shellsLoaded: boolean;
  shellNotices: ShellNotice[];
  notificationsEnabled: boolean;
  notificationPermission: NotificationPermissionState;
  notificationPreferences: NotificationPreferences;
  setNotificationsEnabled(enabled: boolean): Promise<void>;
  updateNotificationPreferences(patch: Partial<NotificationPreferences>): void;
  resetLocalPreferences(): void;
  sendTestNotification(): void;
  settings: AppSettings | null;
  serverStatus: ServerStatus | null;
  statusLoading: boolean;
  updateSettings(patch: Partial<AppSettings>): Promise<UpdateSettingsResult>;
  refreshSettingsStatus(): Promise<void>;
  setModel(model: string): void;
  setThink(think: boolean): void;
  refreshFiles(): Promise<string[]>;
  refreshSessions(): Promise<void>;
  refreshShells(): Promise<void>;
  stopShell(id: string): Promise<void>;
  switchProject(path: string): Promise<SwitchProjectResult>;
  pickProject(): Promise<SwitchProjectResult>;
  send(text: string, attachments?: string[]): Promise<boolean>;
  stop(): Promise<void>;
  newChat(): void;
  openSession(id: string): Promise<void>;
  renameSession(id: string, title: string): Promise<boolean>;
  regenerateTitle(id: string): Promise<boolean>;
  deleteSession(id: string): Promise<boolean>;
  decide: PermissionDecider;
}
