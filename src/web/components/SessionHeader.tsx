import {
  FolderOpen,
  MoreHorizontal,
  PanelRight,
  Plus,
  Brain,
} from 'lucide-react';
import { ModelCallsDrawer } from '@/components/ModelCallsDrawer';
import { SessionTitleText } from '@/components/SessionTitleText';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { TitleStatus } from '@/lib/chat';
import { getContextUsage } from '@/lib/contextUsage';
import { cn } from '@/lib/utils';

interface SessionHeaderProps {
  sessionId?: string | null;
  projectName: string;
  title: string;
  titleStatus: TitleStatus;
  tokens: number;
  contextSize: number;
  connected: boolean;
  think: boolean;
  filesOpen: boolean;
  active: boolean;
  onToggleFiles: () => void;
  onToggleThink: () => void;
  onNewChat: () => void;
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
  connected,
  think,
  filesOpen,
  active,
  onToggleFiles,
  onToggleThink,
  onNewChat,
}: SessionHeaderProps) {
  const contextUsage = getContextUsage(tokens, contextSize);
  const ringColor =
    contextUsage.level === 'critical'
      ? '#ef4444'
      : contextUsage.level === 'warning'
        ? '#f59e0b'
        : '#b5b5b5';
  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-[#242424] bg-[#141414] px-3">
      <div className="flex min-w-0 items-center gap-2">
        <SidebarRevealTrigger className="shrink-0 text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]" />

        <span
          title={connected ? 'Connected to Chief server' : 'Disconnected'}
          className={cn(
            'inline-flex size-2 shrink-0 rounded-full',
            connected ? 'bg-[#4ade80]' : 'bg-[#666666]',
          )}
          aria-hidden="true"
        />
        <span className="shrink-0 text-[13px] text-[#8f8f8f]">{projectName}</span>
        <span className="shrink-0 text-[13px] text-[#555555]">/</span>
        <SessionTitleText
          title={title}
          status={titleStatus}
          className="min-w-0 text-[13px] font-medium text-[#e4e4e4]"
        />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Session menu"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[#7a7a7a] outline-none transition-colors hover:bg-[#222222] hover:text-[#e4e4e4] focus-visible:bg-[#222222] focus-visible:text-[#e4e4e4] data-[state=open]:bg-[#222222] data-[state=open]:text-[#e4e4e4]"
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" sideOffset={6} className="w-60">
            <DropdownMenuItem
              disabled={active}
              title={active ? 'Stop the current run to start a new chat.' : undefined}
              onSelect={() => {
                if (!active) onNewChat();
              }}
              className="gap-2 px-2.5 py-1.5 text-xs text-[#d4d4d4]"
            >
              <Plus className="size-3.5 text-muted-foreground" aria-hidden="true" />
              New chat
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={onToggleThink}
              className="gap-2 px-2.5 py-1.5 text-xs text-[#d4d4d4]"
            >
              <Brain className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">Thinking</span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {think ? 'ON' : 'OFF'}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={onToggleFiles}
              className="gap-2 px-2.5 py-1.5 text-xs text-[#d4d4d4]"
            >
              <FolderOpen className="size-3.5 text-muted-foreground" aria-hidden="true" />
              Project files
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <ModelCallsDrawer sessionId={sessionId} />
        <div
          title={`${tokens.toLocaleString()} of ${contextSize.toLocaleString()} context tokens used (${contextUsage.percent}%)`}
          className="inline-flex items-center gap-1.5 px-1.5 py-1 text-[12px] text-[#9a9a9a]"
        >
          <svg
            viewBox="0 0 12 12"
            className="size-3 shrink-0"
            aria-hidden="true"
          >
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

        {active ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex" tabIndex={0}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled
                  title="Stop the current run to start a new chat."
                  aria-label="New chat"
                  className="text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]"
                >
                  <Plus className="size-4" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">Stop the current run to start a new chat.</TooltipContent>
          </Tooltip>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onNewChat}
            title="New chat"
            aria-label="New chat"
            className="text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onToggleFiles}
          title={filesOpen ? 'Close project files' : 'Open project files'}
          aria-label={filesOpen ? 'Close project files' : 'Open project files'}
          aria-pressed={filesOpen}
          className={cn(
            'transition-colors',
            filesOpen
              ? 'bg-[#262626] text-[#e4e4e4]'
              : 'text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]',
          )}
        >
          <PanelRight className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </header>
  );
}
