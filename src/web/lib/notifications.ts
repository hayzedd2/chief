/**
 * Browser notification helpers for Chief.
 *
 * The preference is stored per browser in localStorage. The actual OS/browser
 * notification permission is controlled by the Notification API and must be
 * requested from a user gesture (the settings toggle).
 */

export const NOTIFICATIONS_PREF_KEY = 'chief.notifications';
export const LEGACY_NOTIFICATIONS_PREF_KEY = 'chief.notificationsEnabled';
export const NOTIFICATION_ICON = '/chief-favicon.svg';

export type NotificationPermissionState = NotificationPermission | 'unsupported';
export type NotificationEvent = 'complete' | 'permission' | 'question' | 'shell';

export interface NotificationPreferences {
  enabled: boolean;
  onComplete: boolean;
  onPermission: boolean;
  onQuestion: boolean;
  onShell: boolean;
  sound: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: false,
  onComplete: true,
  onPermission: true,
  onQuestion: true,
  onShell: true,
  sound: false,
};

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && typeof Notification !== 'undefined';
}

export function getNotificationPermission(): NotificationPermissionState {
  if (!notificationsSupported()) return 'unsupported';
  return Notification.permission;
}

export function readNotificationPreferences(): NotificationPreferences {
  const defaults = { ...DEFAULT_NOTIFICATION_PREFERENCES };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(NOTIFICATIONS_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed)) {
        return {
          enabled: booleanOr(parsed.enabled, defaults.enabled),
          onComplete: booleanOr(parsed.onComplete, defaults.onComplete),
          onPermission: booleanOr(parsed.onPermission, defaults.onPermission),
          onQuestion: booleanOr(parsed.onQuestion, defaults.onQuestion),
          onShell: booleanOr(parsed.onShell, defaults.onShell),
          sound: booleanOr(parsed.sound, defaults.sound),
        };
      }
    }
    const legacyEnabled =
      window.localStorage.getItem(LEGACY_NOTIFICATIONS_PREF_KEY) === 'true';
    return { ...defaults, enabled: legacyEnabled };
  } catch {
    return defaults;
  }
}

export function writeNotificationPreferences(preferences: NotificationPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify(preferences));
    window.localStorage.removeItem(LEGACY_NOTIFICATIONS_PREF_KEY);
  } catch {
    // Ignore storage failures (private mode, quota).
  }
}

export function resetNotificationPreferences(): NotificationPreferences {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(NOTIFICATIONS_PREF_KEY);
      window.localStorage.removeItem(LEGACY_NOTIFICATIONS_PREF_KEY);
    } catch {
      // Ignore storage failures (private mode, quota).
    }
  }
  return { ...DEFAULT_NOTIFICATION_PREFERENCES };
}

/** Legacy boolean helper kept for older callers and preferences. */
export function readNotificationsEnabled(): boolean {
  return readNotificationPreferences().enabled;
}

/** Legacy boolean helper kept for older callers and preferences. */
export function writeNotificationsEnabled(enabled: boolean): void {
  writeNotificationPreferences({
    ...readNotificationPreferences(),
    enabled,
  });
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

export function shouldNotifyForEvent(options: {
  preferences: NotificationPreferences;
  event: NotificationEvent;
  permission: NotificationPermissionState;
  inBackground: boolean;
}): boolean {
  if (
    !shouldShowNotification({
      enabled: options.preferences.enabled,
      permission: options.permission,
      inBackground: options.inBackground,
    })
  ) {
    return false;
  }
  switch (options.event) {
    case 'complete':
      return options.preferences.onComplete;
    case 'permission':
      return options.preferences.onPermission;
    case 'question':
      return options.preferences.onQuestion;
    case 'shell':
      return options.preferences.onShell;
  }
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

export function questionNotification(
  sessionTitle: string,
  question: string,
): NotificationContent {
  const session = truncate(sessionTitle, 60);
  const text = truncate(question, 140);
  return {
    title: 'Chief has a question',
    body: session ? `${session} — ${text}` : text,
  };
}

export function shellNotification(options: {
  sessionTitle: string;
  command: string;
  status: 'finished' | 'failed' | 'stopped';
  exitCode: number | null;
}): NotificationContent {
  const title =
    options.status === 'stopped'
      ? 'Shell stopped'
      : options.status === 'failed'
        ? 'Shell failed'
        : 'Shell finished';
  const exit =
    options.status === 'failed' && options.exitCode !== null
      ? ` (exit ${options.exitCode})`
      : '';
  const detail = `${truncate(options.command, 120)}${exit}`;
  const session = truncate(options.sessionTitle, 50);
  return {
    title,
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

/** Play a short built-in beep using the Web Audio API. Failures are ignored. */
export function playNotificationSound(): void {
  if (typeof window === 'undefined') return;
  const AudioCtor =
    window.AudioContext ??
    (window as typeof window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtor) return;
  try {
    const context = new AudioCtor();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(660, context.currentTime + 0.12);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, context.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.18);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.onended = () => {
      void context.close().catch(() => undefined);
    };
    oscillator.start();
    oscillator.stop(context.currentTime + 0.18);
    void context.resume?.().catch(() => undefined);
  } catch {
    // Audio may be blocked by autoplay policies or unavailable.
  }
}

export function testNotificationContent(): NotificationContent {
  return {
    title: 'Chief notifications are working',
    body: 'You will be notified when a reply finishes, Chief needs permission, a question is waiting, or a background shell ends.',
  };
}
