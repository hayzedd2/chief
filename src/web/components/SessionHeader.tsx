import {
  FolderOpen,
  MoreHorizontal,
  PanelRight,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

interface SessionHeaderProps {
  workspaceName: string;
  title: string;
  tokens: number;
  connected: boolean;
  think: boolean;
  filesOpen: boolean;
  savedPermissions: string[];
  onToggleFiles: () => void;
  onToggleThink: () => void;
  onRevokePermission: (tool?: string) => Promise<void>;
  onReset: () => Promise<void>;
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
  savedPermissions,
  onToggleFiles,
  onToggleThink,
  onRevokePermission,
  onReset,
}: SessionHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  async function handleRevokePermission(tool?: string) {
    if (revoking) return;
    setPermissionError(null);
    setRevoking(tool ?? '*');
    try {
      await onRevokePermission(tool);
    } catch (cause) {
      setPermissionError(
        cause instanceof Error && cause.message
          ? cause.message
          : 'Could not update saved permissions.',
      );
    } finally {
      setRevoking(null);
    }
  }

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-[#242424] bg-[#141414] px-4">
      <div className="flex min-w-0 items-center gap-2">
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

        <div ref={menuRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              setMenuOpen((prev) => {
                if (!prev) setPermissionError(null);
                return !prev;
              });
            }}
            aria-label="Session menu"
            aria-expanded={menuOpen}
            className="inline-flex size-6 items-center justify-center rounded-md text-[#7a7a7a] transition-colors hover:bg-[#222222] hover:text-[#e4e4e4]"
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </button>

          {menuOpen ? (
            <div className="absolute top-full left-0 z-30 mt-1 w-60 overflow-hidden rounded-lg border border-[#343434] bg-[#1a1a1a] p-1 shadow-lg">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void onReset();
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-[#d4d4d4] hover:bg-[#262626]"
              >
                <RotateCcw className="size-3.5 text-muted-foreground" aria-hidden="true" />
                New session
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleThink();
                }}
                className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs text-[#d4d4d4] hover:bg-[#262626]"
              >
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Thinking
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {think ? 'ON' : 'OFF'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleFiles();
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-[#d4d4d4] hover:bg-[#262626]"
              >
                <FolderOpen className="size-3.5 text-muted-foreground" aria-hidden="true" />
                Workspace files
              </button>

              <div className="my-1 h-px bg-[#2e2e2e]" />
              <div className="px-2.5 pt-0.5 pb-1 text-[10px] font-medium tracking-wide text-[#7a7a7a] uppercase">
                Saved permissions
              </div>
              {savedPermissions.length === 0 ? (
                <div className="px-2.5 py-1 text-[11px] text-muted-foreground">None</div>
              ) : (
                <div className="max-h-40 overflow-y-auto scrollbar-subtle">
                  {savedPermissions.map((tool) => (
                    <div
                      key={tool}
                      className="flex items-center justify-between gap-2 px-2.5 py-1"
                    >
                      <span className="min-w-0 truncate font-mono text-[11px] text-[#d4d4d4]">
                        {tool}
                      </span>
                      <button
                        type="button"
                        disabled={revoking !== null}
                        onClick={() => void handleRevokePermission(tool)}
                        title={`Forget ${tool}`}
                        aria-label={`Forget saved permission for ${tool}`}
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-[#8a8a8a] transition-colors hover:bg-[#2e2e2e] hover:text-[#e4e4e4] disabled:opacity-40"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={revoking !== null}
                    onClick={() => void handleRevokePermission()}
                    className="mt-0.5 w-full rounded-sm px-2.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-[#262626] hover:text-[#d4d4d4] disabled:opacity-40"
                  >
                    {revoking === '*' ? 'Clearing…' : 'Clear saved permissions'}
                  </button>
                </div>
              )}
              {permissionError ? (
                <p role="alert" className="px-2.5 py-1 text-[11px] text-destructive">
                  {permissionError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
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

        <button
          type="button"
          onClick={() => void onReset()}
          title="New session"
          aria-label="New session"
          className="inline-flex size-7 items-center justify-center rounded-md text-[#8c8c8c] transition-colors hover:bg-[#222222] hover:text-[#e4e4e4]"
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onToggleFiles}
          title={filesOpen ? 'Close workspace files' : 'Open workspace files'}
          aria-label={filesOpen ? 'Close workspace files' : 'Open workspace files'}
          aria-pressed={filesOpen}
          className={cn(
            'inline-flex size-7 items-center justify-center rounded-md transition-colors',
            filesOpen
              ? 'bg-[#262626] text-[#e4e4e4]'
              : 'text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]',
          )}
        >
          <PanelRight className="size-4" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
