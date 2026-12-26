import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  fetchSessionExportFile,
  fetchSessionExportText,
  type SessionExportFormat,
} from '@/lib/sessionExport';
import { cn } from '@/lib/utils';

interface SessionExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string | null;
  title: string;
  activeRun?: boolean;
}

interface SessionExportFormProps {
  sessionId: string | null;
  title: string;
  activeRun: boolean;
  onClose: () => void;
}

const COPY_FEEDBACK_MS = 1600;

function SessionExportForm({
  sessionId,
  title,
  activeRun,
  onClose,
}: SessionExportFormProps) {
  const radioName = useId();
  const [format, setFormat] = useState<SessionExportFormat>('md');
  const [includeThinking, setIncludeThinking] = useState(false);
  const [includeTools, setIncludeTools] = useState(false);
  const [busy, setBusy] = useState<'copy' | 'download' | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const unavailable = !sessionId || activeRun;
  const controlsDisabled = unavailable || busy !== null;

  const clearCopiedTimer = () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      clearCopiedTimer();
    },
    [],
  );

  const updateChoice = (update: () => void) => {
    clearCopiedTimer();
    setCopied(false);
    setError(null);
    update();
  };

  const handleCopy = async () => {
    if (!sessionId || controlsDisabled) return;
    clearCopiedTimer();
    setCopied(false);
    setError(null);
    setBusy('copy');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const text = await fetchSessionExportText(
        sessionId,
        { format, includeThinking, includeTools },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard access is unavailable in this browser.');
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        throw new Error('Could not copy export. Check clipboard permission and try again.');
      }
      if (controller.signal.aborted) return;
      setCopied(true);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, COPY_FEEDBACK_MS);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : 'Could not copy chat.',
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(null);
      }
    }
  };

  const handleDownload = async () => {
    if (!sessionId || controlsDisabled) return;
    clearCopiedTimer();
    setCopied(false);
    setError(null);
    setBusy('download');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const { blob, filename } = await fetchSessionExportFile(
        sessionId,
        { format, includeThinking, includeTools },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : 'Could not download chat.',
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(null);
      }
    }
  };

  return (
    <>
      <div>
        <DialogTitle>Export chat</DialogTitle>
        <DialogDescription className="mt-1 leading-relaxed">
          Download or copy “{title}” as a Markdown transcript or structured JSON.
        </DialogDescription>
      </div>

      <fieldset className="space-y-1.5" disabled={controlsDisabled}>
        <legend className="mb-1.5 text-[12px] font-medium text-[#b3b3b3]">
          Format
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { value: 'md', label: 'Markdown', suffix: '.md' },
              { value: 'json', label: 'JSON', suffix: '.json' },
            ] as const
          ).map((option) => {
            const selected = format === option.value;
            return (
              <label
                key={option.value}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-[13px] transition-colors focus-within:ring-2 focus-within:ring-[#525252]',
                  selected
                    ? 'border-[#525252] bg-[#262626] text-[#f0f0f0]'
                    : 'border-[#303030] bg-[#181818] text-[#b5b5b5] hover:border-[#3a3a3a] hover:text-[#e4e4e4]',
                  controlsDisabled && 'cursor-default opacity-50',
                )}
              >
                <input
                  type="radio"
                  name={radioName}
                  value={option.value}
                  checked={selected}
                  disabled={controlsDisabled}
                  onChange={() => updateChoice(() => setFormat(option.value))}
                  className="sr-only"
                />
                <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                <span className="shrink-0 text-[11px] text-[#7d7d7d]">
                  {option.suffix}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="space-y-2">
        <div className="text-[12px] font-medium text-[#b3b3b3]">Include</div>
        <label
          className={cn(
            'flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#2c2c2c] bg-[#181818] px-3 py-2.5 transition-colors hover:border-[#3a3a3a]',
            controlsDisabled && 'cursor-default opacity-50',
          )}
        >
          <input
            type="checkbox"
            checked={includeThinking}
            disabled={controlsDisabled}
            onChange={(event) =>
              updateChoice(() => setIncludeThinking(event.target.checked))
            }
            className="mt-0.5 size-3.5 shrink-0 accent-[#d4d4d4]"
          />
          <span className="min-w-0">
            <span className="block text-[13px] text-[#e4e4e4]">Include thinking</span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-[#8a8a8a]">
              Reasoning blocks captured during runs.
            </span>
          </span>
        </label>
        <label
          className={cn(
            'flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#2c2c2c] bg-[#181818] px-3 py-2.5 transition-colors hover:border-[#3a3a3a]',
            controlsDisabled && 'cursor-default opacity-50',
          )}
        >
          <input
            type="checkbox"
            checked={includeTools}
            disabled={controlsDisabled}
            onChange={(event) => updateChoice(() => setIncludeTools(event.target.checked))}
            className="mt-0.5 size-3.5 shrink-0 accent-[#d4d4d4]"
          />
          <span className="min-w-0">
            <span className="block text-[13px] text-[#e4e4e4]">
              Include tool calls/outputs
            </span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-[#8a8a8a]">
              Tool names, arguments, and results, including shell commands.
            </span>
          </span>
        </label>
      </div>

      {activeRun ? (
        <p
          role="status"
          className="rounded-md border border-[#3b3525] bg-[#211d14] px-3 py-2 text-xs text-[#c9b37d]"
        >
          Stop the current run to export this chat.
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-[#4a2b2b] bg-[#1e1616] px-3 py-2 text-xs text-[#e59393]"
        >
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="mr-auto text-[#b5b5b5] hover:bg-[#2a2a2a] hover:text-[#e4e4e4]"
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={controlsDisabled}
          onClick={() => void handleCopy()}
          className="border-[#333333] bg-transparent text-[#e4e4e4] hover:bg-[#262626] hover:text-white"
        >
          {copied ? 'Copied' : busy === 'copy' ? 'Copying…' : 'Copy'}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={controlsDisabled}
          onClick={() => void handleDownload()}
          className="bg-[#d4d4d4] text-[#141414] hover:bg-white"
        >
          {busy === 'download' ? 'Downloading…' : 'Download'}
        </Button>
      </div>
    </>
  );
}

/**
 * Shared export dialog used by the session header and sidebar. Format and
 * inclusion choices reset each time the dialog opens.
 */
export function SessionExportDialog({
  open,
  onOpenChange,
  sessionId,
  title,
  activeRun = false,
}: SessionExportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="w-[calc(100%-2rem)] max-w-md gap-4 rounded-xl border border-[#2f2f2f] bg-[#1b1b1b] p-5 text-[#e4e4e4] shadow-xl"
      >
        <SessionExportForm
          sessionId={sessionId}
          title={title}
          activeRun={activeRun}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
