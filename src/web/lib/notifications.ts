/**
 * Browser notification helpers for Chief.
 *
 * The preference is stored per browser in localStorage. The actual OS/browser
 * notification permission is controlled by the Notification API and must be
 * requested from a user gesture (the settings toggle).
 */

export const NOTIFICATIONS_PREF_KEY = 'chief.notificationsEnabled';
export const NOTIFICATION_ICON = '/chief-favicon.svg';

export type NotificationPermissionState = NotificationPermission | 'unsupported';

export interface DesktopNotificationPayload {
  title: string;
  body: string;
  tag?: string;
  requireInteraction?: boolean;
}

export interface NotificationContent {
  title: string;
  body: string;
}

function truncate(text: string, maxLength: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && typeof Notification !== 'undefined';
}

export function getNotificationPermission(): NotificationPermissionState {
  if (!notificationsSupported()) return 'unsupported';
  return Notification.permission;
}

export function readNotificationsEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(NOTIFICATIONS_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeNotificationsEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (enabled) {
      window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, 'true');
    } else {
      window.localStorage.removeItem(NOTIFICATIONS_PREF_KEY);
    }
  } catch {
    // Ignore storage failures (private mode, quota).
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!notificationsSupported()) return 'unsupported';
  if (Notification.permission !== 'default') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return getNotificationPermission();
  }
}

/** True when the Chief tab is hidden or its window does not have focus. */
export function isPageInBackground(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.hidden) return true;
  if (typeof document.hasFocus === 'function') {
    return !document.hasFocus();
  }
  return false;
}

export function shouldShowNotification(options: {
  enabled: boolean;
  permission: NotificationPermissionState;
  inBackground: boolean;
}): boolean {
  return options.enabled && options.permission === 'granted' && options.inBackground;
}

export function permissionNotification(
  sessionTitle: string,
  toolName: string,
  preview: string,
): NotificationContent {
  const firstPreviewLine = preview
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const target = firstPreviewLine ? truncate(firstPreviewLine, 100) : '';
  const detail = target ? `${toolName}: ${target}` : toolName;
  const session = truncate(sessionTitle, 60);
  return {
    title: 'Chief needs permission',
    body: session ? `${session} — ${detail}` : detail,
  };
}

export function completionNotification(options: {
  sessionTitle: string;
  finalText: string;
  hasError: boolean;
}): NotificationContent {
  const title = options.hasError ? 'Chief stopped with an error' : 'Chief finished';
  const body =
    truncate(options.finalText, 140) ||
    truncate(options.sessionTitle, 80) ||
    'The reply is ready.';
  return { title, body };
}

/**
 * Show a desktop notification if permission has already been granted.
 * Returns the Notification instance when one was created.
 */
export function showDesktopNotification(
  payload: DesktopNotificationPayload,
): Notification | null {
  if (!notificationsSupported() || Notification.permission !== 'granted') {
    return null;
  }
  try {
    const notification = new Notification(payload.title, {
      body: payload.body,
      icon: NOTIFICATION_ICON,
      ...(payload.tag ? { tag: payload.tag } : {}),
      ...(payload.requireInteraction ? { requireInteraction: true } : {}),
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus failures in restricted contexts.
      }
      notification.close();
    };
    return notification;
  } catch {
    return null;
  }
}

export function testNotificationContent(): NotificationContent {
  return {
    title: 'Chief notifications are working',
    body: 'You will be notified when a reply finishes or Chief needs permission while Chief is in the background.',
  };
}
