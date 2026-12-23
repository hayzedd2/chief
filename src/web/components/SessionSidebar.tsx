import { ChevronDown, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChiefLogo } from '@/components/ChiefLogo';
import { SessionTitleText } from '@/components/SessionTitleText';
import { createAvatarGradient } from '@/lib/avatar';
import type { SessionSummary } from '@/lib/chat';
import { sessionTitleText } from '@/lib/sessionTitles';
import { cn } from '@/lib/utils';

interface SessionSidebarProps {
  sessions: SessionSummary[];
  currentSessionId: string | null;
  active: boolean;
  settingsActive: boolean;
  onNewChat: () => void;
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onOpenSettings: () => void;
}

interface SessionSidebarItemProps {
  session: SessionSummary;
  active: boolean;
  current: boolean;
  onOpen: () => void;
  onDelete: () => void;
}

const ACTIVE_RUN_TOOLTIP = 'Stop the current run to switch chats.';
const ACTIVE_RUN_NEW_CHAT_TOOLTIP = 'Stop the current run to start a new chat.';

function SidebarTooltip({
  children,
  content,
  tabIndex,
}: {
  children: ReactNode;
  content: string | null;
  tabIndex?: number;
}) {
  if (!content) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="block w-full" tabIndex={tabIndex}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{content}</TooltipContent>
    </Tooltip>
  );
}

function SessionSidebarItem({
  session,
  active,
  current,
  onOpen,
  onDelete,
}: SessionSidebarItemProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const title = sessionTitleText(session.title, session.title_status);
  const tooltip = active ? ACTIVE_RUN_TOOLTIP : null;

  return (
    <SidebarMenuItem className="group/row">
      <SidebarTooltip content={tooltip} tabIndex={active ? 0 : undefined}>
        <SidebarMenuButton
          isActive={current}
          disabled={active}
          onClick={() => {
            if (!active) onOpen();
          }}
          aria-label={title}
          className="h-9 rounded-lg px-3 pr-10 text-[14px] font-normal text-[#ececec] hover:bg-[#242424] hover:text-white data-active:bg-[#2c2c2c] data-active:text-white"
        >
          <SessionTitleText
            title={session.title}
            status={session.title_status}
            className="min-w-0 flex-1 text-left"
          />
        </SidebarMenuButton>
      </SidebarTooltip>

      {!active ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Chat options for ${title}`}
              className={cn(
                'absolute top-1/2 right-1.5 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-[#b5b5b5] outline-none transition-opacity hover:bg-[#3a3a3a] hover:text-white focus-visible:bg-[#3a3a3a] focus-visible:text-white',
                menuOpen
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100',
              )}
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6} className="w-40">
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setConfirmOpen(true)}
              className="gap-2 px-2 py-1.5 text-[13px]"
            >
              <Trash2 aria-hidden="true" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete chat?</AlertDialogTitle>
            <AlertDialogDescription>
              “{title}” and its messages will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">Cancel</AlertDialogCancel>
            <AlertDialogAction
              size="sm"
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false);
                onDelete();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarMenuItem>
  );
}

export function SessionSidebar({
  sessions,
  currentSessionId,
  active,
  settingsActive,
  onNewChat,
  onOpenSession,
  onDeleteSession,
  onOpenSettings,
}: SessionSidebarProps) {
  const newChatTooltip = active ? ACTIVE_RUN_NEW_CHAT_TOOLTIP : null;
  const [avatarGradient] = useState(() => createAvatarGradient());

  return (
    <Sidebar collapsible="offcanvas" className="border-[#1f1f1f]">
      <SidebarHeader className="gap-0 px-3 pt-3 pb-2">
        <div className="flex h-9 items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-2">
            <ChiefLogo className="size-6 text-[#f2f2f2]" />
            <span className="text-[22px] leading-none font-semibold tracking-[-0.03em] text-[#f2f2f2]">
              chief
            </span>
          </span>
          <SidebarTrigger className="text-[#b0b0b0] hover:bg-[#242424] hover:text-white" />
        </div>

        <SidebarMenu className="mt-3">
          <SidebarMenuItem>
            <SidebarTooltip content={newChatTooltip} tabIndex={active ? 0 : undefined}>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  if (!active) onNewChat();
                }}
                disabled={active}
                aria-label="New chat"
                className="h-10 w-full justify-start gap-2.5 px-3 text-[14px] font-normal text-[#f1f1f1] hover:bg-[#242424] hover:text-white"
              >
                <Plus className="size-[18px]" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-left">New chat</span>
              </Button>
            </SidebarTooltip>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="px-3 py-2">
          <div className="mb-1.5 flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-[#b3b3b3]">
            <span>Recents</span>
            <ChevronDown className="size-3.5 text-[#8a8a8a]" aria-hidden="true" />
          </div>
          <SidebarGroupContent>
            {sessions.length === 0 ? (
              <div className="px-3 py-1 text-[14px] text-[#848484]">No chats yet</div>
            ) : (
              <SidebarMenu className="gap-0.5">
                {sessions.map((session) => (
                  <SessionSidebarItem
                    key={session.id}
                    session={session}
                    active={active}
                    current={session.id === currentSessionId}
                    onOpen={() => onOpenSession(session.id)}
                    onDelete={() => onDeleteSession(session.id)}
                  />
                ))}
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-[#1f1f1f] px-3 py-3">
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open settings"
          aria-current={settingsActive ? 'page' : undefined}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-[#242424] focus-visible:bg-[#242424]',
            settingsActive && 'bg-[#242424]',
          )}
        >
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tracking-wide text-white shadow-sm ring-1 ring-white/20"
            style={{ background: avatarGradient, borderRadius: '9999px' }}
          >
            AZ
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-[#ececec]">Hayzedd</span>
            <span className="block truncate text-[11px] text-[#8a8a8a]">Settings</span>
          </span>
        </button>
      </SidebarFooter>
    </Sidebar>
  );
}
