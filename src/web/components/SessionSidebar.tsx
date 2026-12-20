import { MessageSquare, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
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
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { SessionSummary } from '@/lib/chat';
import { formatRelativeTime } from '@/lib/relativeTime';
import { cn } from '@/lib/utils';

interface SessionSidebarProps {
  sessions: SessionSummary[];
  currentSessionId: string | null;
  active: boolean;
  onNewChat: () => void;
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
}

interface SessionSidebarItemProps {
  session: SessionSummary;
  active: boolean;
  current: boolean;
  now: number;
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
  now,
  onOpen,
  onDelete,
}: SessionSidebarItemProps) {
  const { state, isMobile } = useSidebar();
  const collapsed = state === 'collapsed' && !isMobile;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const title = session.title.trim() || 'New chat';
  const relativeTime = formatRelativeTime(session.updated_at, now);
  const tooltip = active ? ACTIVE_RUN_TOOLTIP : collapsed ? title : null;

  return (
    <SidebarMenuItem>
      <SidebarTooltip content={tooltip} tabIndex={active ? 0 : undefined}>
        <SidebarMenuButton
          isActive={current}
          disabled={active}
          onClick={() => {
            if (!active) onOpen();
          }}
          aria-label={title}
          className={cn(
            'h-auto min-h-10 items-start gap-2 py-1.5 pr-7 text-[#c7c7c7] hover:bg-[#242424] hover:text-[#f0f0f0] data-active:bg-[#262626] data-active:text-[#f0f0f0]',
            collapsed && 'items-center justify-center pr-2',
          )}
        >
          <MessageSquare
            className={cn(
              'mt-0.5 size-3.5 shrink-0 text-[#8a8a8a]',
              collapsed && 'mt-0',
              current && 'text-[#d4d4d4]',
            )}
            aria-hidden="true"
          />
          {collapsed ? null : (
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden">
              <span className="truncate text-[13px] leading-4 font-medium">{title}</span>
              <span className="truncate text-[11px] leading-4 text-[#818181]">
                {relativeTime}
              </span>
            </span>
          )}
        </SidebarMenuButton>
      </SidebarTooltip>

      {!active && !collapsed ? (
        <SidebarMenuAction
          type="button"
          showOnHover
          onClick={(event) => {
            event.stopPropagation();
            setConfirmOpen(true);
          }}
          aria-label={`Delete chat ${title}`}
          title="Delete chat"
          className="top-1/2 right-1.5 -translate-y-1/2 text-[#8a8a8a] hover:bg-[#333333] hover:text-[#e4e4e4]"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </SidebarMenuAction>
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
  onNewChat,
  onOpenSession,
  onDeleteSession,
}: SessionSidebarProps) {
  const { state, isMobile } = useSidebar();
  const collapsed = state === 'collapsed' && !isMobile;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
  }, [sessions]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const newChatTooltip = active
    ? ACTIVE_RUN_NEW_CHAT_TOOLTIP
    : collapsed
      ? 'New chat'
      : null;

  return (
    <Sidebar collapsible="icon" className="border-[#242424]">
      <SidebarHeader className="gap-2 border-b border-[#242424] p-2">
        <div
          className={cn(
            'flex h-8 items-center gap-2 px-2 text-[15px] font-semibold tracking-tight text-[#ececec]',
            collapsed && 'justify-center px-0',
          )}
        >
          <span className="inline-flex size-5 items-center justify-center rounded-md bg-[#e4e4e4] text-[11px] font-bold text-[#141414]">
            C
          </span>
          {collapsed ? null : <span>chief</span>}
        </div>

        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarTooltip content={newChatTooltip} tabIndex={active ? 0 : undefined}>
              <SidebarMenuButton
                onClick={() => {
                  if (!active) onNewChat();
                }}
                disabled={active}
                aria-label="New chat"
                className={cn(
                  'h-9 border border-[#343434] bg-[#202020] px-2.5 text-[#e4e4e4] hover:border-[#474747] hover:bg-[#282828] hover:text-white',
                  collapsed && 'justify-center px-0',
                )}
              >
                <Plus className="size-4" aria-hidden="true" />
                {collapsed ? null : <span className="min-w-0 flex-1">New chat</span>}
              </SidebarMenuButton>
            </SidebarTooltip>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="p-2">
          <SidebarGroupLabel className="h-7 px-2 text-[11px] font-medium tracking-wide text-[#7d7d7d] uppercase">
            Chats
          </SidebarGroupLabel>
          <SidebarGroupContent>
            {sessions.length === 0 ? (
              <div
                className={cn(
                  'px-2 py-3 text-xs text-[#7d7d7d]',
                  collapsed && 'hidden',
                )}
              >
                No chats yet
              </div>
            ) : (
              <SidebarMenu className="gap-0.5">
                {sessions.map((session) => (
                  <SessionSidebarItem
                    key={session.id}
                    session={session}
                    active={active}
                    current={session.id === currentSessionId}
                    now={now}
                    onOpen={() => onOpenSession(session.id)}
                    onDelete={() => onDeleteSession(session.id)}
                  />
                ))}
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
