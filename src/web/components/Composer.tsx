import {
  ArrowUp,
  Check,
  ChevronDown,
  FolderOpen,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface ComposerProps {
  model: string;
  models: string[];
  think: boolean;
  active: boolean;
  files: string[];
  attachments: string[];
  onAttachmentsChange: (next: string[]) => void;
  onModelChange: (model: string) => void;
  onThinkChange: (think: boolean) => void;
  onRefreshFiles: () => Promise<string[]>;
  onSend: (text: string, attachments?: string[]) => Promise<boolean>;
  onStop: () => Promise<void>;
  onNewChat: () => void;
  onToggleFiles: () => void;
  autoFocus?: boolean;
}

interface SlashCommand {
  name: string;
  description: string;
  action: 'new' | 'think' | 'files';
}

const SLASH_COMMANDS: SlashCommand[] = [
  { name: '/new', description: 'Start a new chat', action: 'new' },
  { name: '/clear', description: 'Start a new chat', action: 'new' },
  { name: '/think', description: 'Toggle model thinking mode', action: 'think' },
  { name: '/files', description: 'Toggle workspace files panel', action: 'files' },
];

export function Composer({
  model,
  models,
  think,
  active,
  files,
  attachments,
  onAttachmentsChange,
  onModelChange,
  onThinkChange,
  onRefreshFiles,
  onSend,
  onStop,
  onNewChat,
  onToggleFiles,
  autoFocus = false,
}: ComposerProps) {
  const [value, setValue] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canSend = value.trim().length > 0 && !active;

  // Detect active inline "/" command or "@" context trigger
  const slashMatch = useMemo(() => {
    if (!value.startsWith('/') || value.includes(' ') || value.includes('\n')) return null;
    const query = value.toLowerCase();
    return SLASH_COMMANDS.filter((cmd) => cmd.name.startsWith(query));
  }, [value]);

  const atMatch = useMemo(() => {
    const match = /(?:^|\s)@([^\s]*)$/.exec(value);
    if (!match) return null;
    return match[1] ?? '';
  }, [value]);

  const filteredFiles = useMemo(() => {
    const query = (atMatch ?? '').toLowerCase();
    return files
      .filter((file) => !attachments.includes(file))
      .filter((file) => (query ? file.toLowerCase().includes(query) : true))
      .slice(0, 20);
  }, [atMatch, attachments, files]);

  const showSlashMenu = slashMatch !== null && slashMatch.length > 0;
  const showFileMenu = fileMenuOpen || atMatch !== null;

  useEffect(() => {
    setSelectedIndex(0);
  }, [value, fileMenuOpen, modelMenuOpen]);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (!formRef.current?.contains(event.target as Node)) {
        setModelMenuOpen(false);
        setFileMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  function attachFile(filePath: string, stripAtToken: boolean) {
    if (!attachments.includes(filePath)) {
      onAttachmentsChange([...attachments, filePath]);
    }
    if (stripAtToken) {
      setValue((prev) => prev.replace(/(?:^|\s)@[^\s]*$/, (match) => (match.startsWith(' ') ? ' ' : '')));
    }
    setFileMenuOpen(false);
    textareaRef.current?.focus();
  }

  function removeAttachment(filePath: string) {
    onAttachmentsChange(attachments.filter((item) => item !== filePath));
  }

  function runSlashCommand(command: SlashCommand) {
    setValue('');
    if (command.action === 'new') {
      if (!active) onNewChat();
    } else if (command.action === 'think') {
      onThinkChange(!think);
    } else if (command.action === 'files') {
      onToggleFiles();
    }
    textareaRef.current?.focus();
  }

  async function submit() {
    const text = value.trim();
    if (!text || active) return;

    // Handle exact slash commands on Enter
    const exactCmd = SLASH_COMMANDS.find((cmd) => cmd.name === text.toLowerCase());
    if (exactCmd) {
      runSlashCommand(exactCmd);
      return;
    }

    const currentAttachments = attachments;
    setValue('');
    onAttachmentsChange([]);
    setFileMenuOpen(false);
    setModelMenuOpen(false);

    const ok = await onSend(text, currentAttachments);
    if (!ok) {
      setValue(text);
      onAttachmentsChange(currentAttachments);
    }
    textareaRef.current?.focus();
  }

  return (
    <form
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        if (active) {
          void onStop();
          return;
        }
        void submit();
      }}
      className="relative   border shadow-sm border-[#2f2f2f] bg-[#1e1e1e] transition-colors focus-within:border-[#4a4a4a]"
    >
      {/* Slash command popup */}
      {showSlashMenu && slashMatch ? (
        <div
          role="listbox"
          aria-label="Commands"
          className="absolute right-[-1px] bottom-full left-[-1px] z-30 mb-1.5 overflow-hidden border border-[#343434] bg-[#1a1a1a] shadow-lg"
        >
          <div className="border-b border-[#282828] px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            Commands
          </div>
          {slashMatch.map((cmd, index) => (
            <button
              key={cmd.name}
              type="button"
              onClick={() => runSlashCommand(cmd)}
              className={cn(
                'flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] transition-colors',
                index === selectedIndex ? 'bg-[#262626] text-foreground' : 'text-[#cfcfcf] hover:bg-[#222222]',
              )}
            >
              <span className="font-mono text-xs text-foreground">{cmd.name}</span>
              <span className="text-xs text-muted-foreground">{cmd.description}</span>
            </button>
          ))}
        </div>
      ) : null}

      {/* File context popup (@ or + button) */}
      {showFileMenu && !showSlashMenu ? (
        <div
          role="listbox"
          aria-label="Workspace files"
          className="absolute right-[-1px] bottom-full left-[-1px] z-30 mb-1.5 max-h-60 overflow-y-auto  border border-[#343434] bg-[#1a1a1a] shadow-lg scrollbar-subtle"
        >
          <div className="flex items-center justify-between border-b border-[#282828] px-3 py-1.5">
            <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              Attach workspace context
            </span>
            <button
              type="button"
              onClick={() => {
                setFileMenuOpen(false);
                onToggleFiles();
              }}
              className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <FolderOpen className="size-3" aria-hidden="true" />
              Browse
            </button>
          </div>
          {filteredFiles.length === 0 ? (
            <div className="px-3 py-3 text-xs text-muted-foreground">
              {files.length === 0
                ? 'No files in workspace yet.'
                : 'No matching workspace files.'}
            </div>
          ) : (
            filteredFiles.map((file, index) => (
              <button
                key={file}
                type="button"
                onClick={() => attachFile(file, atMatch !== null)}
                className={cn(
                  'flex w-full items-center gap-2.5 px-3 py-1.5 text-left font-mono text-xs transition-colors',
                  index === selectedIndex ? 'bg-[#262626] text-foreground' : 'text-[#cfcfcf] hover:bg-[#222222]',
                )}
              >
                <FileTypeIcon path={file} className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{file}</span>
              </button>
            ))
          )}
        </div>
      ) : null}

      {/* Attached file chips */}
      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 border-b border-[#2a2a2a] px-3 py-1.5">
          {attachments.map((file) => (
            <span
              key={file}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#343434] bg-[#252525] px-2 py-0.5 font-mono text-[11px] text-[#dedede]"
            >
              <FileTypeIcon path={file} className="size-3.5 shrink-0" />
              <span>{file}</span>
              <button
                type="button"
                onClick={() => removeAttachment(file)}
                aria-label={`Remove ${file}`}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <Textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (showSlashMenu && slashMatch) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSelectedIndex((prev) => (prev + 1) % slashMatch.length);
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSelectedIndex((prev) => (prev - 1 + slashMatch.length) % slashMatch.length);
              return;
            }
            if (event.key === 'Tab') {
              event.preventDefault();
              const chosen = slashMatch[selectedIndex];
              if (chosen) runSlashCommand(chosen);
              return;
            }
          }

          if (showFileMenu && !showSlashMenu && filteredFiles.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSelectedIndex((prev) => (prev + 1) % filteredFiles.length);
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSelectedIndex((prev) => (prev - 1 + filteredFiles.length) % filteredFiles.length);
              return;
            }
            if (event.key === 'Tab' || (event.key === 'Enter' && atMatch !== null)) {
              event.preventDefault();
              const chosen = filteredFiles[selectedIndex];
              if (chosen) attachFile(chosen, atMatch !== null);
              return;
            }
          }

          if (event.key === 'Escape') {
            setFileMenuOpen(false);
            setModelMenuOpen(false);
            return;
          }

          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder="Ask anything, / for commands, @ for context..."
        aria-label="Message Chief"
        rows={1}
        disabled={active}
        autoFocus={autoFocus}
        className="max-h-44 min-h-[38px] resize-none overflow-y-auto rounded-none border-0 bg-transparent px-3 pt-2.5 pb-1 text-[14px] leading-snug text-[#e6e6e6] shadow-none placeholder:text-[#787878] focus-visible:border-transparent disabled:bg-transparent"
      />

      {/* Bottom toolbar inside composer */}
      <div className="flex items-center gap-1.5 px-2.5 pt-0.5 pb-2">
        <button
          type="button"
          onClick={() => {
            setModelMenuOpen(false);
            const next = !fileMenuOpen;
            setFileMenuOpen(next);
            if (next) void onRefreshFiles();
          }}
          aria-label="Attach workspace file"
          title="Attach workspace file"
          className={cn(
            'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-[#8e8e8e] transition-colors hover:bg-[#2a2a2a] hover:text-[#e4e4e4]',
            fileMenuOpen && 'bg-[#2a2a2a] text-[#e4e4e4]',
          )}
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>

        {/* Model selector */}
        <div className="relative min-w-0">
          <button
            type="button"
            onClick={() => {
              setFileMenuOpen(false);
              setModelMenuOpen((prev) => !prev);
            }}
            aria-expanded={modelMenuOpen}
            aria-haspopup="listbox"
            className={cn(
              'inline-flex h-7 max-w-full items-center gap-2 rounded-md px-2 text-[13px] text-[#bdbdbd] transition-colors hover:bg-[#2a2a2a] hover:text-[#e8e8e8]',
              modelMenuOpen && 'bg-[#2a2a2a] text-[#e8e8e8]',
            )}
          >
            <span className="truncate">{model}</span>
            <span className="shrink-0 rounded-sm border border-[#3a3a3a] bg-[#262626] px-1.5 py-px text-[11px] font-medium text-[#9e9e9e]">
              Local
            </span>
            {think ? (
              <span className="shrink-0 rounded-sm border border-[#3a3a3a] bg-[#262626] px-1.5 py-px text-[11px] font-medium text-[#c4c4c4]">
                Think
              </span>
            ) : null}
            <ChevronDown className="size-3.5 shrink-0 text-[#7d7d7d]" aria-hidden="true" />
          </button>

          {modelMenuOpen ? (
            <div
              role="listbox"
              aria-label="Select model"
              className="absolute bottom-full left-0 z-30 mb-2 w-64 overflow-hidden rounded-lg border border-[#343434] bg-[#1a1a1a] shadow-lg"
            >
              <div className="border-b border-[#282828] px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Ollama models
              </div>
              <div className="max-h-48 overflow-y-auto scrollbar-subtle">
                {models.map((item) => {
                  const selected = item === model;
                  return (
                    <button
                      key={item}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onModelChange(item);
                        setModelMenuOpen(false);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-[#262626]',
                        selected ? 'text-foreground' : 'text-[#b5b5b5]',
                      )}
                    >
                      <span className="truncate">{item}</span>
                      {selected ? <Check className="size-3.5 shrink-0 text-foreground" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
              <div className="border-t border-[#282828] p-1">
                <button
                  type="button"
                  onClick={() => onThinkChange(!think)}
                  className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs text-[#c7c7c7] transition-colors hover:bg-[#262626]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    Thinking mode
                  </span>
                  <span className={cn('font-mono text-[11px]', think ? 'text-foreground' : 'text-muted-foreground')}>
                    {think ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={active}
                  onClick={() => {
                    if (active) return;
                    setModelMenuOpen(false);
                    onNewChat();
                  }}
                  className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs text-[#c7c7c7] transition-colors hover:bg-[#262626] disabled:pointer-events-none disabled:opacity-40"
                >
                  <RotateCcw className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  New chat
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex-1" />

        {active ? (
          <button
            type="button"
            onClick={() => void onStop()}
            aria-label="Stop generation"
            title="Stop"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-[#d4d4d4] text-[#141414] transition-colors hover:bg-white"
          >
            <Square className="size-3 fill-current" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            aria-label="Send message"
            className={cn(
              'inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors',
              canSend
                ? 'bg-[#a0a0a0] text-[#141414] hover:bg-[#c8c8c8]'
                : 'cursor-not-allowed bg-[#2b2b2b] text-[#595959]',
            )}
          >
            <ArrowUp className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </form>
  );
}
