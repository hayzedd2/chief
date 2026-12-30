import { ArrowLeft, Bell, BellRing, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Button } from '@/components/ui/button';
import type { NotificationPermissionState } from '@/lib/notifications';
import { cn } from '@/lib/utils';

interface SettingsPageProps {
  onBackToChat: () => void;
  notificationsEnabled: boolean;
  notificationPermission: NotificationPermissionState;
  onSetNotificationsEnabled: (enabled: boolean) => Promise<void>;
  onSendTestNotification: () => void;
}

export function SettingsPage({
  onBackToChat,
  notificationsEnabled,
  notificationPermission,
  onSetNotificationsEnabled,
  onSendTestNotification,
}: SettingsPageProps) {
  const [busy, setBusy] = useState(false);
  const unsupported = notificationPermission === 'unsupported';
  const blocked = notificationPermission === 'denied';
  const enabled = notificationsEnabled && notificationPermission === 'granted';
  const canToggle = !unsupported && !blocked && !busy;

  const status = unsupported
    ? 'This browser does not support desktop notifications.'
    : blocked
      ? 'Notifications are blocked for this site. Allow them in your browser site settings, then reload Chief.'
      : enabled
        ? 'On. Chief will notify you when a reply finishes or permission is needed while the tab or window is not focused.'
        : 'Off. Turn this on to get notified when Chief finishes or needs permission while Chief is in the background.';

  async function handleToggle() {
    if (!canToggle) return;
    setBusy(true);
    try {
      await onSetNotificationsEnabled(!enabled);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#141414]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[#242424] bg-[#141414] px-3">
        <SidebarRevealTrigger className="text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]" />
        <Settings2 className="size-4 text-[#8c8c8c]" aria-hidden="true" />
        <span className="text-[13px] font-medium text-[#d4d4d4]">Settings</span>
      </header>

      <div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-6 py-10">
        <div className="w-full max-w-[620px]">
          <h1 className="text-2xl font-semibold tracking-tight text-[#f2f2f2]">Settings</h1>
          <p className="mt-2 max-w-[480px] text-sm leading-6 text-[#9a9a9a]">
            Preferences are stored in this browser.
          </p>

          <section className="mt-8 border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 gap-3">
                <span
                  className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[#333333] bg-[#222222] text-[#b5b5b5]"
                  aria-hidden="true"
                >
                  {enabled ? <BellRing className="size-4" /> : <Bell className="size-4" />}
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm font-medium text-[#ececec]">Desktop notifications</h2>
                  <p className="mt-1 text-[13px] leading-5 text-[#9a9a9a]">{status}</p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="Desktop notifications"
                disabled={!canToggle}
                onClick={() => void handleToggle()}
                className={cn(
                  'relative mt-0.5 inline-flex h-5 w-10 shrink-0 items-center border transition-colors outline-none focus-visible:border-[#6b6b6b] disabled:cursor-not-allowed disabled:opacity-50',
                  enabled
                    ? 'border-[#4a4a4a] bg-[#d4d4d4]'
                    : 'border-[#3a3a3a] bg-[#222222]',
                )}
              >
                <span
                  className={cn(
                    'block size-3 transition-transform',
                    enabled
                      ? 'translate-x-6 bg-[#141414]'
                      : 'translate-x-1 bg-[#777777]',
                  )}
                  aria-hidden="true"
                />
              </button>
            </div>

            {enabled ? (
              <div className="mt-4 border-t border-[#262626] pt-4">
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
            ) : null}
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
