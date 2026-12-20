import { ChevronDown, MessageSquare, MoreHorizontal, SquarePen, Trash2 } from 'lucide-react';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';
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
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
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
  const [menuOpen, setMenuOpen] = useState(false);
  const title = session.title.trim() || 'New chat';
  const relativeTime = formatRelativeTime(session.updated_at, now);
  const tooltip = active ? ACTIVE_RUN_TOOLTIP : collapsed ? title : null;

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
          className={cn(
            'h-9 rounded-lg px-3 text-[14px] font-normal text-[#ececec] hover:bg-[#242424] hover:text-white data-active:bg-[#2c2c2c] data-active:text-white',
            !collapsed && 'pr-10',
            collapsed && 'justify-center px-0',
          )}
        >
          {collapsed ? (
            <MessageSquare
              className={cn('size-[18px] text-[#bdbdbd]', current && 'text-white')}
              aria-hidden="true"
            />
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate text-left">{title}</span>
              <span className="shrink-0 text-[11px] text-[#7f7f7f] transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0">
                {relativeTime}
              </span>
            </>
          )}
        </SidebarMenuButton>
      </SidebarTooltip>

      {!active && !collapsed ? (
        <DropdownMenuPrimitive.Root open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
          <DropdownMenuPrimitive.Trigger asChild>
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
          </DropdownMenuPrimitive.Trigger>
          <DropdownMenuPrimitive.Portal>
            <DropdownMenuPrimitive.Content
              align="end"
              sideOffset={4}
              className="z-50 min-w-48 rounded-2xl border border-[#3d3d3d] bg-[#2a2a2a] p-1.5 text-[14px] text-[#ececec] shadow-xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
            >
              <DropdownMenuPrimitive.Item
                onSelect={() => {
                  setMenuOpen(false);
                  setConfirmOpen(true);
                }}
                className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] text-[#e06c75] outline-none select-none hover:bg-[#383838] focus:bg-[#383838] data-[highlighted]:bg-[#383838]"
              >
                <Trash2 className="size-[18px]" aria-hidden="true" />
                Delete
              </DropdownMenuPrimitive.Item>
            </DropdownMenuPrimitive.Content>
          </DropdownMenuPrimitive.Portal>
        </DropdownMenuPrimitive.Root>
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
    <Sidebar collapsible="icon" className="border-[#1f1f1f]">
      <SidebarHeader className="gap-0 px-3 pt-3 pb-2">
        <div
          className={cn(
            'flex h-9 items-center justify-between gap-2',
            collapsed && 'justify-center px-0',
          )}
        >
          {collapsed ? null : (
            <span className="text-[22px] leading-none font-semibold tracking-[-0.03em] text-[#f2f2f2]">
              chief
            </span>
          )}
          <SidebarTrigger className="text-[#b0b0b0] hover:bg-[#242424] hover:text-white" />
        </div>

        <SidebarMenu className="mt-3">
          <SidebarMenuItem>
            <SidebarTooltip content={newChatTooltip} tabIndex={active ? 0 : undefined}>
              <SidebarMenuButton
                onClick={() => {
                  if (!active) onNewChat();
                }}
                disabled={active}
                aria-label="New chat"
                className={cn(
                  'h-10 rounded-lg bg-[#212121] px-3 text-[14px] font-normal text-[#f1f1f1] hover:bg-[#2c2c2c] hover:text-white disabled:opacity-50',
                  collapsed && 'justify-center px-0',
                )}
              >
                <SquarePen className="size-[18px]" aria-hidden="true" />
                {collapsed ? null : <span className="min-w-0 flex-1 text-left">New chat</span>}
              </SidebarMenuButton>
            </SidebarTooltip>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="px-3 py-2">
          {collapsed ? null : (
            <div className="mb-1.5 flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-[#b3b3b3]">
              <span>Recents</span>
              <ChevronDown className="size-3.5 text-[#8a8a8a]" aria-hidden="true" />
            </div>
          )}
          <SidebarGroupContent>
            {sessions.length === 0 ? (
              <div
                className={cn(
                  'px-3 py-1 text-[14px] text-[#848484]',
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
