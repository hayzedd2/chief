import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from '../../src/web/components/SettingsPage';

vi.mock('@/components/SidebarRevealTrigger', () => ({
  SidebarRevealTrigger: () => null,
}));

describe('SettingsPage notifications', () => {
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
          onSetNotificationsEnabled: vi.fn(async () => undefined),
          onSendTestNotification: vi.fn(),
          ...props,
        }),
      );
    });
    return renderer;
  }

  function toggle(renderer: ReactTestRenderer) {
    return renderer.root.findByProps({ 'aria-label': 'Desktop notifications' });
  }

  function text(renderer: ReactTestRenderer): string {
    return JSON.stringify(renderer.toJSON());
  }

  it('requests notifications when the off switch is clicked', async () => {
    const onSet = vi.fn(async () => undefined);
    const renderer = render({ onSetNotificationsEnabled: onSet });
    expect(toggle(renderer).props['aria-checked']).toBe(false);

    await act(async () => {
      toggle(renderer).props.onClick();
      await Promise.resolve();
    });

    expect(onSet).toHaveBeenCalledWith(true);
  });

  it('turns notifications off when the on switch is clicked', async () => {
    const onSet = vi.fn(async () => undefined);
    const renderer = render({
      notificationsEnabled: true,
      notificationPermission: 'granted',
      onSetNotificationsEnabled: onSet,
    });
    expect(toggle(renderer).props['aria-checked']).toBe(true);
    expect(text(renderer)).toContain('Send test notification');

    await act(async () => {
      toggle(renderer).props.onClick();
      await Promise.resolve();
    });

    expect(onSet).toHaveBeenCalledWith(false);
  });

  it('explains blocked permissions and disables the switch', () => {
    const renderer = render({
      notificationsEnabled: false,
      notificationPermission: 'denied',
    });
    expect(toggle(renderer).props.disabled).toBe(true);
    expect(text(renderer)).toContain('blocked for this site');
  });

  it('explains unsupported browsers and disables the switch', () => {
    const renderer = render({
      notificationsEnabled: false,
      notificationPermission: 'unsupported',
    });
    expect(toggle(renderer).props.disabled).toBe(true);
    expect(text(renderer)).toContain('does not support desktop notifications');
  });

  it('sends a test notification when enabled', () => {
    const onSendTestNotification = vi.fn();
    const renderer = render({
      notificationsEnabled: true,
      notificationPermission: 'granted',
      onSendTestNotification,
    });
    const button = renderer.root
      .findAllByType('button')
      .find((entry) =>
        entry.children.some(
          (child) => typeof child === 'string' && child.includes('Send test notification'),
        ),
      );
    expect(button).toBeDefined();

    act(() => {
      button!.props.onClick();
    });
    expect(onSendTestNotification).toHaveBeenCalledTimes(1);
  });
});
