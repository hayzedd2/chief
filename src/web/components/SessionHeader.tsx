import { MoreHorizontal, PanelRight } from 'lucide-react';
import { useState } from 'react';
import { ModelCallsDrawer } from '@/components/ModelCallsDrawer';
import { SessionDeleteDialog } from '@/components/SessionDeleteDialog';
import { SessionExportDialog } from '@/components/SessionExportDialog';
import { SessionMenuItems } from '@/components/SessionMenuItems';
import { SessionTitleInput } from '@/components/SessionTitleInput';
import { SessionTitleText } from '@/components/SessionTitleText';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { TitleStatus } from '@/lib/chat';
import { getContextUsage } from '@/lib/contextUsage';
import { sessionTitleText } from '@/lib/sessionTitles';
import { cn } from '@/lib/utils';

interface SessionHeaderProps {
  sessionId?: string | null;
  projectName: string;
  title: string;
  titleStatus: TitleStatus;
  tokens: number;
  contextSize: number;
  filesOpen: boolean;
  activeRun?: boolean;
  onToggleFiles: () => void;
  onRenameSession: (id: string, title: string) => Promise<boolean>;
  onRegenerateTitle: (id: string) => Promise<boolean>;
  onDeleteSession: (id: string) => void;
}

function formatTokens(count: number): string {
  if (count <= 0) return '0';
  if (count < 1000) return String(count);
  const k = count / 1000;
  return k >= 10 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
}

export function SessionHeader({
  sessionId,
  projectName,
  title,
  titleStatus,
  tokens,
  contextSize,
  filesOpen,
  activeRun = false,
  onToggleFiles,
  onRenameSession,
  onRegenerateTitle,
  onDeleteSession,
}: SessionHeaderProps) {
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [exportingSessionId, setExportingSessionId] = useState<string | null>(null);
  const renaming = Boolean(sessionId) && renamingSessionId === sessionId;
  const deleting = Boolean(sessionId) && deletingSessionId === sessionId;
  const exporting = Boolean(sessionId) && exportingSessionId === sessionId;
  const contextUsage = getContextUsage(tokens, contextSize);
  const ringColor =
    contextUsage.level === 'critical'
      ? '#ef4444'
      : contextUsage.level === 'warning'
        ? '#f59e0b'
        : '#b5b5b5';

  return (
    <>
      <header className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-[#242424] bg-[#141414] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <SidebarRevealTrigger className="shrink-0 rounded-none text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]" />

          <span className="shrink-0 text-[13px] text-[#8f8f8f]">{projectName}</span>
          <span className="shrink-0 text-[13px] text-[#555555]">/</span>
          {renaming && sessionId ? (
            <SessionTitleInput
              initialTitle={sessionTitleText(title, titleStatus)}
              onSave={async (nextTitle) => {
                const saved = await onRenameSession(sessionId, nextTitle);
                if (saved) setRenamingSessionId(null);
                return saved;
              }}
              onCancel={() => setRenamingSessionId(null)}
              ariaLabel="Rename current chat"
              className="h-7 w-56 max-w-[45vw] px-2 text-[13px] font-semibold"
            />
          ) : (
            <>
              <SessionTitleText
                title={title}
                status={titleStatus}
                className="min-w-0 text-[13px] font-semibold text-[#f2f2f2]"
              />

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Session menu"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-none text-[#b5b5b5] outline-none transition-colors hover:bg-[#222222] hover:text-[#e4e4e4] focus-visible:bg-[#222222] focus-visible:text-[#e4e4e4] data-[state=open]:bg-[#222222] data-[state=open]:text-[#e4e4e4]"
                  >
                    <MoreHorizontal className="size-4" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <SessionMenuItems
                  align="start"
                  sideOffset={6}
                  onRename={() => {
                    if (sessionId) setRenamingSessionId(sessionId);
                  }}
                  onRegenerateTitle={() => {
                    if (sessionId) void onRegenerateTitle(sessionId);
                  }}
                  onExport={() => {
                    if (sessionId) setExportingSessionId(sessionId);
                  }}
                  exportDisabled={!sessionId || activeRun}
                  onDelete={() => {
                    if (sessionId) setDeletingSessionId(sessionId);
                  }}
                />
              </DropdownMenu>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            title={`${tokens.toLocaleString()} of ${contextSize.toLocaleString()} context tokens used (${contextUsage.percent}%)`}
            className="inline-flex items-center gap-1.5 px-1.5 py-1 text-[12px] text-[#9a9a9a]"
          >
            <svg viewBox="0 0 12 12" className="size-3 shrink-0" aria-hidden="true">
              <circle cx="6" cy="6" r="5" fill="none" stroke="#3a3a3a" strokeWidth="1.5" />
              {contextUsage.fraction > 0 ? (
                <g transform="rotate(-90 6 6)">
                  <circle
                    cx="6"
                    cy="6"
                    r="5"
                    fill="none"
                    stroke={ringColor}
                    strokeWidth="1.5"
                    pathLength={100}
                    strokeDasharray={100}
                    strokeDashoffset={100 - contextUsage.fraction * 100}
                    strokeLinecap="round"
                  />
                </g>
              ) : null}
            </svg>
            <span className="tabular-nums">{formatTokens(tokens)}</span>
          </div>

          <ModelCallsDrawer sessionId={sessionId} />

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onToggleFiles}
            title={filesOpen ? 'Close project files' : 'Open project files'}
            aria-label={filesOpen ? 'Close project files' : 'Open project files'}
            aria-pressed={filesOpen}
            className={cn(
              'rounded-none transition-colors',
              filesOpen
                ? 'bg-[#262626] text-[#e4e4e4]'
                : 'text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]',
            )}
          >
            <PanelRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <SessionDeleteDialog
        open={deleting}
        onOpenChange={(open) => {
          setDeletingSessionId(open && sessionId ? sessionId : null);
        }}
        title={sessionTitleText(title, titleStatus)}
        onConfirm={() => {
          if (sessionId) onDeleteSession(sessionId);
        }}
      />

      <SessionExportDialog
        open={exporting}
        onOpenChange={(open) => {
          setExportingSessionId(open && sessionId ? sessionId : null);
        }}
        sessionId={sessionId ?? null}
        title={sessionTitleText(title, titleStatus)}
        activeRun={activeRun}
      />
    </>
  );
}
