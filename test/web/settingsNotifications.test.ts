import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from '../../src/web/components/SettingsPage';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../../src/web/lib/notifications';
import type { AppSettings, ServerStatus } from '../../src/web/lib/settings';

vi.mock('@/components/SidebarRevealTrigger', () => ({
  SidebarRevealTrigger: () => null,
}));

const DEFAULT_SETTINGS: AppSettings = {
  permissionMode: 'safe',
  allowedTools: [],
  defaultModel: 'qwen3.5:4b',
  defaultThink: false,
};

const SERVER_STATUS: ServerStatus = {
  version: '0.1.0',
  projectRoot: '/tmp/project',
  dbPath: '/tmp/project/data/chief.db',
  logsDir: '/tmp/project/logs',
  mcpConfigPaths: ['/Users/me/.chief/mcp.json'],
  mcpServers: [
    {
      name: 'docket',
      description: 'Docket tools',
      transport: 'stdio',
      connected: true,
      tools: 2,
    },
    {
      name: 'broken',
      transport: 'http',
      connected: false,
      tools: 0,
      error: 'connection refused',
    },
  ],
  mcpWarnings: ['MCP server "broken" failed to connect'],
  skills: [
    {
      name: 'commit-mood',
      description: 'Write good commits',
      path: '/tmp/project/skills/commit-mood/SKILL.md',
    },
  ],
  skillDirectories: ['/tmp/project/skills', '/Users/me/.chief/skills'],
  protectedTools: ['delete_path', 'edit_file', 'shell', 'write_file'],
};

describe('SettingsPage', () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  function render(
    props: Partial<React.ComponentProps<typeof SettingsPage>> = {},
  ): ReactTestRenderer {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        React.createElement(SettingsPage, {
          onBackToChat: vi.fn(),
          notificationsEnabled: false,
          notificationPermission: 'default',
          notificationPreferences: DEFAULT_NOTIFICATION_PREFERENCES,
          onSetNotificationsEnabled: vi.fn(async () => undefined),
          onUpdateNotificationPreferences: vi.fn(),
          onSendTestNotification: vi.fn(),
          settings: DEFAULT_SETTINGS,
          models: ['qwen3.5:4b', 'llama3.2:3b'],
          onUpdateSettings: vi.fn(async () => ({ ok: true })),
          serverStatus: null,
          statusLoading: false,
          onRefreshStatus: vi.fn(async () => undefined),
          connected: true,
          onClearRecentProjects: vi.fn(),
          onResetLocalPreferences: vi.fn(),
          ...props,
        }),
      );
    });
    return renderer;
  }

  function switchByLabel(renderer: ReactTestRenderer, label: string) {
    return renderer.root.findByProps({ role: 'switch', 'aria-label': label });
  }

  function radioByLabel(renderer: ReactTestRenderer, label: string) {
    return renderer.root.findByProps({ role: 'radio', 'aria-label': label });
  }

  function buttonWithText(renderer: ReactTestRenderer, text: string) {
    return renderer.root
      .findAllByType('button')
      .find((entry) =>
        entry.children.some(
          (child) => typeof child === 'string' && child.includes(text),
        ),
      );
  }

  function text(renderer: ReactTestRenderer): string {
    return JSON.stringify(renderer.toJSON());
  }

  it('requests notifications when the off switch is clicked', async () => {
    const onSet = vi.fn(async () => undefined);
    const renderer = render({ onSetNotificationsEnabled: onSet });
    expect(switchByLabel(renderer, 'Desktop notifications').props['aria-checked']).toBe(
      false,
    );

    await act(async () => {
      switchByLabel(renderer, 'Desktop notifications').props.onClick();
      await Promise.resolve();
    });

    expect(onSet).toHaveBeenCalledWith(true);
  });

  it('turns notifications off and reveals event toggles when enabled', async () => {
    const onSet = vi.fn(async () => undefined);
    const onUpdatePreferences = vi.fn();
    const renderer = render({
      notificationsEnabled: true,
      notificationPermission: 'granted',
      notificationPreferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        enabled: true,
      },
      onSetNotificationsEnabled: onSet,
      onUpdateNotificationPreferences: onUpdatePreferences,
    });
    expect(switchByLabel(renderer, 'Desktop notifications').props['aria-checked']).toBe(
      true,
    );
    expect(text(renderer)).toContain('Send test notification');

    act(() => {
      switchByLabel(renderer, 'Notify when a chat finishes').props.onClick();
    });
    expect(onUpdatePreferences).toHaveBeenCalledWith({ onComplete: false });

    act(() => {
      switchByLabel(renderer, 'Play a sound with notifications').props.onClick();
    });
    expect(onUpdatePreferences).toHaveBeenCalledWith({ sound: true });

    await act(async () => {
      switchByLabel(renderer, 'Desktop notifications').props.onClick();
      await Promise.resolve();
    });
    expect(onSet).toHaveBeenCalledWith(false);
  });

  it('explains blocked permissions and disables the switch', () => {
    const renderer = render({
      notificationsEnabled: false,
      notificationPermission: 'denied',
    });
    expect(switchByLabel(renderer, 'Desktop notifications').props.disabled).toBe(true);
    expect(text(renderer)).toContain('blocked for this site');
  });

  it('explains unsupported browsers and disables the switch', () => {
    const renderer = render({
      notificationsEnabled: false,
      notificationPermission: 'unsupported',
    });
    expect(switchByLabel(renderer, 'Desktop notifications').props.disabled).toBe(true);
    expect(text(renderer)).toContain('does not support desktop notifications');
  });

  it('sends a test notification when enabled', () => {
    const onSendTestNotification = vi.fn();
    const renderer = render({
      notificationsEnabled: true,
      notificationPermission: 'granted',
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: true },
      onSendTestNotification,
    });
    const button = buttonWithText(renderer, 'Send test notification');
    expect(button).toBeDefined();

    act(() => {
      button!.props.onClick();
    });
    expect(onSendTestNotification).toHaveBeenCalledTimes(1);
  });

  it('changes approval mode and confirms trust mode before saving', async () => {
    const onUpdate = vi.fn(async () => ({ ok: true }));
    const renderer = render({ onUpdateSettings: onUpdate });

    await act(async () => {
      radioByLabel(renderer, 'Allow safe read-only commands').props.onClick();
      await Promise.resolve();
    });
    expect(onUpdate).toHaveBeenCalledWith({ permissionMode: 'safe' });

    onUpdate.mockClear();
    act(() => {
      radioByLabel(renderer, 'Trust all protected tools').props.onClick();
    });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(text(renderer)).toContain('Trust all protected tools?');

    const confirm = buttonWithText(renderer, 'Trust all tools');
    expect(confirm).toBeDefined();
    await act(async () => {
      confirm!.props.onClick();
      await Promise.resolve();
    });
    expect(onUpdate).toHaveBeenCalledWith({ permissionMode: 'trust' });
  });

  it('toggles and clears persistently allowed tools', async () => {
    const onUpdate = vi.fn(async () => ({ ok: true }));
    const renderer = render({ onUpdateSettings: onUpdate });

    await act(async () => {
      switchByLabel(renderer, 'Always allow edit_file').props.onClick();
      await Promise.resolve();
    });
    expect(onUpdate).toHaveBeenCalledWith({ allowedTools: ['edit_file'] });

    onUpdate.mockClear();
    const rendererWithTools = render({
      settings: { ...DEFAULT_SETTINGS, allowedTools: ['edit_file'] },
      onUpdateSettings: onUpdate,
    });
    const clear = buttonWithText(rendererWithTools, 'Clear');
    expect(clear).toBeDefined();
    await act(async () => {
      clear!.props.onClick();
      await Promise.resolve();
    });
    expect(onUpdate).toHaveBeenCalledWith({ allowedTools: [] });
  });

  it('updates default model and thinking mode', async () => {
    const onUpdate = vi.fn(async () => ({ ok: true }));
    const renderer = render({ onUpdateSettings: onUpdate });

    await act(async () => {
      renderer.root
        .findByProps({ 'aria-label': 'Default model' })
        .props.onChange({ target: { value: 'llama3.2:3b' } });
      await Promise.resolve();
    });
    expect(onUpdate).toHaveBeenCalledWith({ defaultModel: 'llama3.2:3b' });

    onUpdate.mockClear();
    await act(async () => {
      switchByLabel(renderer, 'Default thinking mode').props.onClick();
      await Promise.resolve();
    });
    expect(onUpdate).toHaveBeenCalledWith({ defaultThink: true });
  });

  it('shows MCP, skills, and diagnostics status and refreshes it', async () => {
    const onRefresh = vi.fn(async () => undefined);
    const renderer = render({
      serverStatus: SERVER_STATUS,
      onRefreshStatus: onRefresh,
    });
    const content = text(renderer);
    expect(content).toContain('/Users/me/.chief/mcp.json');
    expect(content).toContain('docket');
    expect(content).toContain('Connected · 2 tools · stdio');
    expect(content).toContain('connection refused');
    expect(content).toContain('commit-mood');
    expect(content).toContain('/tmp/project/data/chief.db');
    expect(content).toContain('0.1.0');

    const refresh = buttonWithText(renderer, 'Refresh');
    await act(async () => {
      refresh!.props.onClick();
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('clears recent projects and resets browser preferences', () => {
    const onClearRecentProjects = vi.fn();
    const onResetLocalPreferences = vi.fn();
    const renderer = render({ onClearRecentProjects, onResetLocalPreferences });

    act(() => {
      buttonWithText(renderer, 'Clear recent projects')!.props.onClick();
      buttonWithText(renderer, 'Reset browser preferences')!.props.onClick();
    });
    expect(onClearRecentProjects).toHaveBeenCalledTimes(1);
    expect(onResetLocalPreferences).toHaveBeenCalledTimes(1);
  });
});
