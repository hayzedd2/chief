import { ChevronDown, MoreHorizontal, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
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
import { SessionDeleteDialog } from '@/components/SessionDeleteDialog';
import { SessionExportDialog } from '@/components/SessionExportDialog';
import { SessionMenuItems } from '@/components/SessionMenuItems';
import { SessionTitleInput } from '@/components/SessionTitleInput';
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
  onRenameSession: (id: string, title: string) => Promise<boolean>;
  onRegenerateTitle: (id: string) => Promise<boolean>;
  onDeleteSession: (id: string) => void;
  onOpenSettings: () => void;
}

interface SessionSidebarItemProps {
  session: SessionSummary;
  active: boolean;
  current: boolean;
  onOpen: () => void;
  onRenameSession: (id: string, title: string) => Promise<boolean>;
  onRegenerateTitle: (id: string) => Promise<boolean>;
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
  onRenameSession,
  onRegenerateTitle,
  onDelete,
}: SessionSidebarItemProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const title = sessionTitleText(session.title, session.title_status);
  const tooltip = active ? ACTIVE_RUN_TOOLTIP : null;

  return (
    <SidebarMenuItem className="group/row">
      {renaming ? (
        <SessionTitleInput
          initialTitle={title}
          onSave={async (nextTitle) => {
            const saved = await onRenameSession(session.id, nextTitle);
            if (saved) setRenaming(false);
            return saved;
          }}
          onCancel={() => setRenaming(false)}
          ariaLabel={`Rename ${title}`}
          className="h-9 w-full rounded-lg px-3 text-[14px]"
        />
      ) : (
        <>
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
              <SessionMenuItems
                align="end"
                sideOffset={6}
                onRename={() => setRenaming(true)}
                onRegenerateTitle={() => {
                  void onRegenerateTitle(session.id);
                }}
                onExport={() => setExportOpen(true)}
                exportDisabled={active}
                onDelete={() => setConfirmOpen(true)}
              />
            </DropdownMenu>
          ) : null}
        </>
      )}

      <SessionDeleteDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={title}
        onConfirm={onDelete}
      />

      <SessionExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        sessionId={session.id}
        title={title}
        activeRun={active}
      />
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
  onRenameSession,
  onRegenerateTitle,
  onDeleteSession,
  onOpenSettings,
}: SessionSidebarProps) {
  const newChatTooltip = active ? ACTIVE_RUN_NEW_CHAT_TOOLTIP : null;
  const [avatarGradient] = useState(() => createAvatarGradient());
  const [recentsOpen, setRecentsOpen] = useState(true);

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
          <button
            type="button"
            onClick={() => setRecentsOpen((open) => !open)}
            aria-expanded={recentsOpen}
            aria-controls="sidebar-recents"
            className="mb-1.5 flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[13px] font-medium text-[#b3b3b3] outline-none transition-colors hover:text-[#e4e4e4] focus-visible:text-[#e4e4e4]"
          >
            <span>Recents</span>
            <ChevronDown
              className={cn(
                'size-3.5 text-[#8a8a8a] transition-transform',
                !recentsOpen && '-rotate-90',
              )}
              aria-hidden="true"
            />
          </button>
          <SidebarGroupContent id="sidebar-recents" hidden={!recentsOpen}>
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
                    onRenameSession={onRenameSession}
                    onRegenerateTitle={onRegenerateTitle}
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
