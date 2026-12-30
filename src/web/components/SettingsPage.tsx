import {
  ArrowLeft,
  Bell,
  BellRing,
  CircleAlert,
  Database,
  RefreshCw,
  Settings2,
  Shield,
  SlidersHorizontal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Button } from '@/components/ui/button';
import type {
  NotificationPermissionState,
  NotificationPreferences,
} from '@/lib/notifications';
import type {
  AppSettings,
  PermissionMode,
  ServerStatus,
  UpdateSettingsResult,
} from '@/lib/settings';
import { cn } from '@/lib/utils';

interface SettingsPageProps {
  onBackToChat: () => void;
  notificationsEnabled: boolean;
  notificationPermission: NotificationPermissionState;
  notificationPreferences: NotificationPreferences;
  onSetNotificationsEnabled: (enabled: boolean) => Promise<void>;
  onUpdateNotificationPreferences: (patch: Partial<NotificationPreferences>) => void;
  onSendTestNotification: () => void;
  settings: AppSettings | null;
  models: string[];
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<UpdateSettingsResult>;
  serverStatus: ServerStatus | null;
  statusLoading: boolean;
  onRefreshStatus: () => Promise<void>;
  connected: boolean;
  onClearRecentProjects: () => void;
  onResetLocalPreferences: () => void;
}

type NotificationToggleKey =
  | 'onComplete'
  | 'onPermission'
  | 'onQuestion'
  | 'onShell'
  | 'sound';

const PERMISSION_MODES: Array<{
  value: PermissionMode;
  label: string;
  description: string;
  danger?: boolean;
}> = [
  {
    value: 'ask',
    label: 'Ask every time',
    description: 'Prompt before file edits, deletes, and shell commands.',
  },
  {
    value: 'safe',
    label: 'Allow safe read-only commands',
    description:
      'Run safe shell commands like git status and ls automatically; ask for everything else.',
  },
  {
    value: 'trust',
    label: 'Trust all protected tools',
    description: 'Run edits, deletes, and shell commands without asking.',
    danger: true,
  },
];

const NOTIFICATION_TOGGLES: Array<{
  key: NotificationToggleKey;
  label: string;
  description: string;
}> = [
  {
    key: 'onComplete',
    label: 'Notify when a chat finishes',
    description: 'A reply completed, including runs that stopped with an error.',
  },
  {
    key: 'onPermission',
    label: 'Notify when permission is needed',
    description: 'A tool is waiting for your approval.',
  },
  {
    key: 'onQuestion',
    label: 'Notify when Chief asks a question',
    description: 'A question card is waiting for an answer.',
  },
  {
    key: 'onShell',
    label: 'Notify when a shell finishes',
    description: 'A background or detached shell exits or is stopped.',
  },
  {
    key: 'sound',
    label: 'Play a sound with notifications',
    description: 'Play a short beep when a notification fires.',
  },
];

const FALLBACK_PROTECTED_TOOLS = ['write_file', 'edit_file', 'delete_path', 'shell'];

function ToggleSwitch({
  checked,
  disabled = false,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative mt-0.5 inline-flex h-5 w-10 shrink-0 items-center border transition-colors outline-none focus-visible:border-[#6b6b6b] disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'border-[#4a4a4a] bg-[#d4d4d4]' : 'border-[#3a3a3a] bg-[#222222]',
      )}
    >
      <span
        className={cn(
          'block size-3 transition-transform',
          checked ? 'translate-x-6 bg-[#141414]' : 'translate-x-1 bg-[#777777]',
        )}
        aria-hidden="true"
      />
    </button>
  );
}

export function SettingsPage({
  onBackToChat,
  notificationsEnabled,
  notificationPermission,
  notificationPreferences,
  onSetNotificationsEnabled,
  onUpdateNotificationPreferences,
  onSendTestNotification,
  settings,
  models,
  onUpdateSettings,
  serverStatus,
  statusLoading,
  onRefreshStatus,
  connected,
  onClearRecentProjects,
  onResetLocalPreferences,
}: SettingsPageProps) {
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [pendingTrust, setPendingTrust] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const unsupported = notificationPermission === 'unsupported';
  const blocked = notificationPermission === 'denied';
  const notificationsActive =
    notificationsEnabled && notificationPermission === 'granted';
  const canToggleNotifications = !unsupported && !blocked && !notificationBusy;

  const notificationStatus = unsupported
    ? 'This browser does not support desktop notifications.'
    : blocked
      ? 'Notifications are blocked for this site. Allow them in your browser site settings, then reload Chief.'
      : notificationsActive
        ? 'On. Chief will notify you while the tab or window is not focused.'
        : 'Off. Turn this on to get notified when Chief finishes or needs you while Chief is in the background.';

  const permissionMode = settings?.permissionMode ?? 'safe';
  const allowedTools = settings?.allowedTools ?? [];
  const defaultModel = settings?.defaultModel ?? '';
  const defaultThink = settings?.defaultThink ?? false;
  const modelOptions = Array.from(
    new Set([defaultModel, ...models].filter((model) => model.length > 0)),
  );
  const protectedTools = Array.from(
    new Set([
      ...FALLBACK_PROTECTED_TOOLS,
      ...(serverStatus?.protectedTools ?? []),
      ...allowedTools,
    ]),
  ).sort();
  const settingsBusy = savingKey !== null;
  const settingsDisabled = !settings || settingsBusy;

  async function handleNotificationToggle() {
    if (!canToggleNotifications) return;
    setNotificationBusy(true);
    try {
      await onSetNotificationsEnabled(!notificationsActive);
    } finally {
      setNotificationBusy(false);
    }
  }

  async function saveSettings(key: string, patch: Partial<AppSettings>): Promise<boolean> {
    setSavingKey(key);
    setSettingsError(null);
    try {
      const result = await onUpdateSettings(patch);
      if (!result.ok) {
        setSettingsError(result.error ?? 'Could not save settings.');
        return false;
      }
      return true;
    } finally {
      setSavingKey(null);
    }
  }

  function selectPermissionMode(mode: PermissionMode) {
    if (!settings || settingsBusy) return;
    if (mode === 'trust' && permissionMode !== 'trust') {
      setPendingTrust(true);
      return;
    }
    void saveSettings('permissionMode', { permissionMode: mode });
  }

  function toggleAllowedTool(tool: string, next: boolean) {
    const nextTools = next
      ? [...new Set([...allowedTools, tool])].sort()
      : allowedTools.filter((item) => item !== tool);
    void saveSettings('allowedTools', { allowedTools: nextTools });
  }

  function updateNotificationPreference(key: NotificationToggleKey, next: boolean) {
    const patch: Partial<NotificationPreferences> = { [key]: next };
    onUpdateNotificationPreferences(patch);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#141414]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[#242424] bg-[#141414] px-3">
        <SidebarRevealTrigger className="text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]" />
        <Settings2 className="size-4 text-[#8c8c8c]" aria-hidden="true" />
        <span className="text-[13px] font-medium text-[#d4d4d4]">Settings</span>
      </header>

      <div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-6 py-10 scrollbar-subtle">
        <div className="w-full max-w-[680px]">
          <h1 className="text-2xl font-semibold tracking-tight text-[#f2f2f2]">Settings</h1>
          <p className="mt-2 max-w-[520px] text-sm leading-6 text-[#9a9a9a]">
            Permissions and chat defaults are stored on the Chief server. Notifications and
            browser preferences stay in this browser.
          </p>

          {settingsError ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 border border-[#4a2b2b] bg-[#1e1616] px-3 py-2 text-xs text-[#e59393]"
            >
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{settingsError}</span>
            </div>
          ) : null}

          <section className="mt-8 border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <div className="flex gap-3">
              <span
                className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[#333333] bg-[#222222] text-[#b5b5b5]"
                aria-hidden="true"
              >
                <Shield className="size-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-[#ececec]">Permissions</h2>
                <p className="mt-1 text-[13px] leading-5 text-[#9a9a9a]">
                  Control when Chief asks before editing files, deleting paths, or running
                  commands.
                </p>
              </div>
            </div>

            <div
              role="radiogroup"
              aria-label="Approval mode"
              className="mt-4 space-y-2 border-t border-[#262626] pt-4"
            >
              {PERMISSION_MODES.map((mode) => {
                const selected = permissionMode === mode.value;
                return (
                  <button
                    key={mode.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={mode.label}
                    disabled={!settings || settingsBusy}
                    onClick={() => selectPermissionMode(mode.value)}
                    className={cn(
                      'flex w-full items-start gap-3 border px-3 py-2.5 text-left transition-colors outline-none focus-visible:border-[#6b6b6b] disabled:cursor-not-allowed disabled:opacity-50',
                      selected
                        ? mode.danger
                          ? 'border-[#6b3a3a] bg-[#241919]'
                          : 'border-[#555555] bg-[#242424]'
                        : 'border-[#2a2a2a] bg-[#161616] hover:border-[#3e3e3e]',
                    )}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex size-3.5 shrink-0 items-center justify-center border',
                        selected
                          ? mode.danger
                            ? 'border-[#d88383] bg-[#d88383]'
                            : 'border-[#e4e4e4] bg-[#e4e4e4]'
                          : 'border-[#5a5a5a]',
                      )}
                      aria-hidden="true"
                    >
                      {selected ? <span className="size-1.5 bg-[#141414]" /> : null}
                    </span>
                    <span className="min-w-0">
                      <span
                        className={cn(
                          'block text-[13px] font-medium',
                          mode.danger ? 'text-[#e2a2a2]' : 'text-[#e4e4e4]',
                        )}
                      >
                        {mode.label}
                      </span>
                      <span className="mt-0.5 block text-xs leading-5 text-[#8f8f8f]">
                        {mode.description}
                      </span>
                    </span>
                  </button>
                );
              })}

              {pendingTrust ? (
                <div
                  role="alert"
                  className="border border-[#5a3a3a] bg-[#221818] p-3 text-xs leading-5 text-[#d9a5a5]"
                >
                  <p className="font-medium text-[#f0c0c0]">Trust all protected tools?</p>
                  <p className="mt-1">
                    Chief will edit files, delete paths, and run shell commands without asking
                    in every chat.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setPendingTrust(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => {
                        setPendingTrust(false);
                        void saveSettings('permissionMode', { permissionMode: 'trust' });
                      }}
                    >
                      Trust all tools
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="mt-5 border-t border-[#262626] pt-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-[13px] font-medium text-[#d8d8d8]">
                    Always allowed tools
                  </h3>
                  <p className="mt-1 text-xs leading-5 text-[#8f8f8f]">
                    Selected tools skip permission prompts in every chat.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!settings || settingsBusy || allowedTools.length === 0}
                  onClick={() => void saveSettings('allowedTools', { allowedTools: [] })}
                >
                  Clear
                </Button>
              </div>

              <div className="mt-3 divide-y divide-[#262626] border border-[#262626]">
                {protectedTools.map((tool) => (
                  <div
                    key={tool}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <span className="font-mono text-xs text-[#d4d4d4]">{tool}</span>
                    <ToggleSwitch
                      label={`Always allow ${tool}`}
                      checked={allowedTools.includes(tool)}
                      disabled={settingsDisabled}
                      onChange={(next) => toggleAllowedTool(tool, next)}
                    />
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs leading-5 text-[#777777]">
                “Always allow” choices made on a permission card still last only for the
                current session.
              </p>
            </div>
          </section>

          <section className="mt-4 border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <div className="flex gap-3">
              <span
                className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[#333333] bg-[#222222] text-[#b5b5b5]"
                aria-hidden="true"
              >
                <SlidersHorizontal className="size-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-[#ececec]">Chat defaults</h2>
                <p className="mt-1 text-[13px] leading-5 text-[#9a9a9a]">
                  Defaults used when the server starts or a new chat begins.
                </p>
              </div>
            </div>

            <div className="mt-4 grid gap-3 border-t border-[#262626] pt-4 sm:grid-cols-2">
              <label className="block">
                <span className="block text-[13px] font-medium text-[#d8d8d8]">
                  Default model
                </span>
                <select
                  aria-label="Default model"
                  value={defaultModel}
                  disabled={settingsDisabled}
                  onChange={(event) =>
                    void saveSettings('defaultModel', { defaultModel: event.target.value })
                  }
                  className="mt-2 h-8 w-full border border-[#343434] bg-[#141414] px-2 text-[13px] text-[#e4e4e4] outline-none focus:border-[#5a5a5a] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {modelOptions.length === 0 ? (
                    <option value="">Loading models…</option>
                  ) : (
                    modelOptions.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))
                  )}
                </select>
                <span className="mt-1.5 block text-xs leading-5 text-[#8f8f8f]">
                  The model offered for new chats.
                </span>
              </label>

              <div className="flex items-start justify-between gap-3 border border-[#2a2a2a] bg-[#161616] px-3 py-2.5">
                <div>
                  <span className="block text-[13px] font-medium text-[#d8d8d8]">
                    Default thinking mode
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-[#8f8f8f]">
                    Start new chats with model thinking enabled.
                  </span>
                </div>
                <ToggleSwitch
                  label="Default thinking mode"
                  checked={defaultThink}
                  disabled={settingsDisabled}
                  onChange={(next) =>
                    void saveSettings('defaultThink', { defaultThink: next })
                  }
                />
              </div>
            </div>
          </section>

          <section className="mt-4 border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 gap-3">
                <span
                  className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[#333333] bg-[#222222] text-[#b5b5b5]"
                  aria-hidden="true"
                >
                  {notificationsActive ? (
                    <BellRing className="size-4" />
                  ) : (
                    <Bell className="size-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm font-medium text-[#ececec]">
                    Desktop notifications
                  </h2>
                  <p className="mt-1 text-[13px] leading-5 text-[#9a9a9a]">
                    {notificationStatus}
                  </p>
                </div>
              </div>

              <ToggleSwitch
                label="Desktop notifications"
                checked={notificationsActive}
                disabled={!canToggleNotifications}
                onChange={() => void handleNotificationToggle()}
              />
            </div>

            {notificationsActive ? (
              <div className="mt-4 border-t border-[#262626] pt-4">
                <div className="divide-y divide-[#262626] border border-[#262626]">
                  {NOTIFICATION_TOGGLES.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <span className="block text-[13px] text-[#d8d8d8]">
                          {item.label}
                        </span>
                        <span className="mt-0.5 block text-xs leading-5 text-[#8f8f8f]">
                          {item.description}
                        </span>
                      </div>
                      <ToggleSwitch
                        label={item.label}
                        checked={notificationPreferences[item.key]}
                        onChange={(next) =>
                          updateNotificationPreference(item.key, next)
                        }
                      />
                    </div>
                  ))}
                </div>

                <div className="mt-4">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onSendTestNotification}
                    className="gap-1.5"
                  >
                    <BellRing className="size-3.5" aria-hidden="true" />
                    Send test notification
                  </Button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="mt-4 border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 gap-3">
                <span
                  className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[#333333] bg-[#222222] text-[#b5b5b5]"
                  aria-hidden="true"
                >
                  <Wrench className="size-4" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm font-medium text-[#ececec]">MCP and skills</h2>
                  <p className="mt-1 text-[13px] leading-5 text-[#9a9a9a]">
                    Read-only status for configured MCP servers and discovered skills.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void onRefreshStatus()}
                disabled={statusLoading || !connected}
                className="gap-1.5"
              >
                <RefreshCw
                  className={cn('size-3.5', statusLoading && 'animate-spin')}
                  aria-hidden="true"
                />
                Refresh
              </Button>
            </div>

            {serverStatus ? (
              <div className="mt-4 space-y-4 border-t border-[#262626] pt-4">
                <div>
                  <h3 className="text-[11px] font-medium tracking-wide text-[#8a8a8a] uppercase">
                    MCP config paths
                  </h3>
                  {serverStatus.mcpConfigPaths.length === 0 ? (
                    <p className="mt-1.5 text-xs text-[#777777]">
                      No MCP config paths are configured.
                    </p>
                  ) : (
                    <ul className="mt-1.5 space-y-1">
                      {serverStatus.mcpConfigPaths.map((configPath) => (
                        <li
                          key={configPath}
                          className="font-mono text-[11px] leading-5 break-all text-[#a8a8a8]"
                        >
                          {configPath}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="text-[11px] font-medium tracking-wide text-[#8a8a8a] uppercase">
                    MCP servers
                  </h3>
                  {serverStatus.mcpServers.length === 0 ? (
                    <p className="mt-1.5 text-xs text-[#777777]">
                      No MCP servers connected.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {serverStatus.mcpServers.map((server) => (
                        <li
                          key={server.name}
                          className="flex items-start justify-between gap-3 border border-[#262626] bg-[#161616] px-3 py-2"
                        >
                          <div className="min-w-0">
                            <span className="font-mono text-xs text-[#d4d4d4]">
                              {server.name}
                            </span>
                            {server.description ? (
                              <p className="mt-0.5 text-xs leading-5 text-[#8f8f8f]">
                                {server.description}
                              </p>
                            ) : null}
                            {server.error ? (
                              <p className="mt-1 text-xs leading-5 break-words text-destructive">
                                {server.error}
                              </p>
                            ) : null}
                          </div>
                          <span
                            className={cn(
                              'shrink-0 text-[11px] whitespace-nowrap',
                              server.connected ? 'text-[#79c98f]' : 'text-destructive',
                            )}
                          >
                            {server.connected
                              ? `Connected · ${server.tools} tools · ${server.transport}`
                              : `Failed · ${server.transport}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {serverStatus.mcpWarnings.length > 0 ? (
                    <ul className="mt-2 space-y-1">
                      {serverStatus.mcpWarnings.map((warning, index) => (
                        <li
                          key={`${index}-${warning}`}
                          className="text-xs leading-5 break-words text-[#d9a5a5]"
                        >
                          {warning}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>

                <div>
                  <h3 className="text-[11px] font-medium tracking-wide text-[#8a8a8a] uppercase">
                    Skills
                  </h3>
                  {serverStatus.skills.length === 0 ? (
                    <p className="mt-1.5 text-xs text-[#777777]">No skills discovered.</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {serverStatus.skills.map((skill) => (
                        <li
                          key={`${skill.name}-${skill.path}`}
                          className="border border-[#262626] bg-[#161616] px-3 py-2"
                        >
                          <span className="font-mono text-xs text-[#d4d4d4]">
                            {skill.name}
                          </span>
                          <p className="mt-0.5 text-xs leading-5 text-[#8f8f8f]">
                            {skill.description}
                          </p>
                          <p className="mt-0.5 font-mono text-[11px] leading-5 break-all text-[#6f6f6f]">
                            {skill.path}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                  {serverStatus.skillDirectories.length > 0 ? (
                    <p className="mt-2 font-mono text-[11px] leading-5 break-all text-[#6f6f6f]">
                      Search paths: {serverStatus.skillDirectories.join(', ')}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="mt-4 border-t border-[#262626] pt-4 text-xs text-[#777777]">
                {statusLoading ? 'Loading server status…' : 'Server status unavailable.'}
              </p>
            )}
          </section>

          <section className="mt-4 border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <div className="flex gap-3">
              <span
                className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[#333333] bg-[#222222] text-[#b5b5b5]"
                aria-hidden="true"
              >
                <Database className="size-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-[#ececec]">Data and diagnostics</h2>
                <p className="mt-1 text-[13px] leading-5 text-[#9a9a9a]">
                  Server connection, local storage paths, and browser preferences.
                </p>
              </div>
            </div>

            <dl className="mt-4 space-y-2 border-t border-[#262626] pt-4 text-xs">
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <dt className="text-[#8a8a8a]">Server</dt>
                <dd className={connected ? 'text-[#79c98f]' : 'text-destructive'}>
                  {connected ? 'Connected' : 'Offline'}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <dt className="text-[#8a8a8a]">Version</dt>
                <dd className="font-mono text-[#c7c7c7]">
                  {serverStatus?.version ?? '—'}
                </dd>
              </div>
              {serverStatus?.projectRoot ? (
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                  <dt className="text-[#8a8a8a]">Project folder</dt>
                  <dd className="max-w-full font-mono break-all text-[#c7c7c7]">
                    {serverStatus.projectRoot}
                  </dd>
                </div>
              ) : null}
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <dt className="text-[#8a8a8a]">Database</dt>
                <dd className="max-w-full font-mono break-all text-[#c7c7c7]">
                  {serverStatus?.dbPath ?? '—'}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <dt className="text-[#8a8a8a]">Logs</dt>
                <dd className="max-w-full font-mono break-all text-[#c7c7c7]">
                  {serverStatus?.logsDir ?? '—'}
                </dd>
              </div>
            </dl>

            <div className="mt-4 flex flex-wrap gap-2 border-t border-[#262626] pt-4">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onClearRecentProjects}
                className="gap-1.5"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Clear recent projects
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onResetLocalPreferences}
                className="gap-1.5"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Reset browser preferences
              </Button>
            </div>
          </section>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onBackToChat}
            className="mt-6 gap-1.5"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Back to chat
          </Button>
        </div>
      </div>
    </div>
  );
}
