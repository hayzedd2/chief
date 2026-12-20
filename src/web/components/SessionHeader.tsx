import {
  FolderOpen,
  MoreHorizontal,
  PanelRight,
  Plus,
  Sparkles,
} from 'lucide-react';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface SessionHeaderProps {
  workspaceName: string;
  title: string;
  tokens: number;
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
  workspaceName,
  title,
  tokens,
  connected,
  think,
  filesOpen,
  active,
  onToggleFiles,
  onToggleThink,
  onNewChat,
}: SessionHeaderProps) {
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
        <span className="shrink-0 text-[13px] text-[#8f8f8f]">{workspaceName}</span>
        <span className="shrink-0 text-[13px] text-[#555555]">/</span>
        <span className="min-w-0 truncate text-[13px] font-medium text-[#e4e4e4]">
          {title}
        </span>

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
              <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />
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
              Workspace files
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <div
          title={`${tokens.toLocaleString()} tokens in latest response`}
          className="inline-flex items-center gap-1.5 px-1.5 py-1 text-[12px] text-[#9a9a9a]"
        >
          <span
            className="size-3 rounded-full border border-[#6e6e6e]"
            aria-hidden="true"
          />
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
          title={filesOpen ? 'Close workspace files' : 'Open workspace files'}
          aria-label={filesOpen ? 'Close workspace files' : 'Open workspace files'}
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
