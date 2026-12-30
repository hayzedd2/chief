import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  completionNotification,
  getNotificationPermission,
  isPageInBackground,
  permissionNotification,
  readNotificationsEnabled,
  requestNotificationPermission,
  shouldShowNotification,
  showDesktopNotification,
  testNotificationContent,
  writeNotificationsEnabled,
} from '../../src/web/lib/notifications';

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalNotification = Object.getOwnPropertyDescriptor(globalThis, 'Notification');

function setGlobal(name: 'window' | 'document' | 'Notification', value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted');

  onclick: (() => void) | null = null;
  close = vi.fn();

  constructor(
    public title: string,
    public options: NotificationOptions,
  ) {}
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const [name, descriptor] of [
    ['window', originalWindow],
    ['document', originalDocument],
    ['Notification', originalNotification],
  ] as const) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete (globalThis as Record<string, unknown>)[name];
    }
  }
});

describe('notification helpers', () => {
  it('persists the notification preference in localStorage', () => {
    setGlobal('window', { localStorage: createMemoryStorage() });
    expect(readNotificationsEnabled()).toBe(false);
    writeNotificationsEnabled(true);
    expect(readNotificationsEnabled()).toBe(true);
    writeNotificationsEnabled(false);
    expect(readNotificationsEnabled()).toBe(false);
  });

  it('only shows notifications when enabled, granted, and in the background', () => {
    expect(
      shouldShowNotification({ enabled: true, permission: 'granted', inBackground: true }),
    ).toBe(true);
    expect(
      shouldShowNotification({ enabled: false, permission: 'granted', inBackground: true }),
    ).toBe(false);
    expect(
      shouldShowNotification({ enabled: true, permission: 'default', inBackground: true }),
    ).toBe(false);
    expect(
      shouldShowNotification({ enabled: true, permission: 'denied', inBackground: true }),
    ).toBe(false);
    expect(
      shouldShowNotification({ enabled: true, permission: 'granted', inBackground: false }),
    ).toBe(false);
  });

  it('detects hidden and unfocused pages', () => {
    setGlobal('document', { hidden: true, hasFocus: () => true });
    expect(isPageInBackground()).toBe(true);
    setGlobal('document', { hidden: false, hasFocus: () => false });
    expect(isPageInBackground()).toBe(true);
    setGlobal('document', { hidden: false, hasFocus: () => true });
    expect(isPageInBackground()).toBe(false);
  });

  it('builds readable permission and completion notification content', () => {
    expect(
      permissionNotification('Fix login bug', 'write_file', '\n  src/app.ts\nmore'),
    ).toEqual({
      title: 'Chief needs permission',
      body: 'Fix login bug — write_file: src/app.ts',
    });

    expect(
      completionNotification({
        sessionTitle: 'Fix login bug',
        finalText: 'Updated the handler and ran the tests.',
        hasError: false,
      }),
    ).toEqual({
      title: 'Chief finished',
      body: 'Updated the handler and ran the tests.',
    });

    expect(
      completionNotification({
        sessionTitle: 'Long session title',
        finalText: '',
        hasError: true,
      }),
    ).toEqual({
      title: 'Chief stopped with an error',
      body: 'Long session title',
    });
  });

  it('requests permission only when it has not been decided yet', async () => {
    setGlobal('Notification', MockNotification);
    setGlobal('window', {});
    MockNotification.permission = 'default';
    MockNotification.requestPermission = vi.fn(async () => 'granted');

    await expect(requestNotificationPermission()).resolves.toBe('granted');
    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1);

    MockNotification.permission = 'denied';
    MockNotification.requestPermission = vi.fn(async () => 'granted');
    await expect(requestNotificationPermission()).resolves.toBe('denied');
    expect(MockNotification.requestPermission).not.toHaveBeenCalled();

    expect(getNotificationPermission()).toBe('denied');
  });

  it('creates a desktop notification and focuses Chief when clicked', () => {
    const focus = vi.fn();
    setGlobal('window', { focus });
    setGlobal('Notification', MockNotification);
    MockNotification.permission = 'granted';

    const instance = showDesktopNotification({
      title: 'Chief finished',
      body: 'Done',
      tag: 'chief-completion',
    }) as unknown as MockNotification | null;

    expect(instance).toBeInstanceOf(MockNotification);
    expect(instance?.title).toBe('Chief finished');
    expect(instance?.options).toMatchObject({
      body: 'Done',
      tag: 'chief-completion',
      icon: '/chief-favicon.svg',
    });

    instance?.onclick?.();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(instance?.close).toHaveBeenCalledTimes(1);
  });

  it('does not create a notification without permission', () => {
    setGlobal('window', {});
    setGlobal('Notification', MockNotification);
    MockNotification.permission = 'denied';
    expect(showDesktopNotification(testNotificationContent())).toBeNull();
  });
});
