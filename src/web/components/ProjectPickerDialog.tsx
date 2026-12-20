import { ArrowUp, CornerDownRight, Folder, FolderOpen, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { DirectoryListing, SwitchProjectResult } from '@/lib/chat';

interface ProjectPickerDialogProps {
  open: boolean;
  currentRoot: string;
  onOpenChange: (open: boolean) => void;
  onSelect: (path: string) => Promise<SwitchProjectResult>;
}

export function ProjectPickerDialog({
  open,
  currentRoot,
  onOpenChange,
  onSelect,
}: ProjectPickerDialogProps) {
  const [pathValue, setPathValue] = useState('');
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = useCallback(async (target?: string) => {
    setLoading(true);
    setError(null);
    try {
      const query = target?.trim() ? `?path=${encodeURIComponent(target.trim())}` : '';
      const response = await fetch(`/directories${query}`);
      const data = (await response.json().catch(() => null)) as
        | (DirectoryListing & { error?: string })
        | null;
      if (!response.ok || !data || typeof data.path !== 'string') {
        throw new Error(data?.error || 'Could not open that folder.');
      }
      setListing({
        path: data.path,
        parent: typeof data.parent === 'string' ? data.parent : null,
        directories: Array.isArray(data.directories) ? data.directories : [],
      });
      setPathValue(data.path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open that folder.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPathValue(currentRoot);
    void browse(currentRoot || undefined);
  }, [browse, currentRoot, open]);

  async function submit() {
    const target = pathValue.trim();
    if (!target || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await onSelect(target);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error || 'Could not use that folder.');
      return;
    }
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Open project folder</DialogTitle>
          <DialogDescription>
            Choose the folder Chief should work in. Each new chat keeps the folder it starts
            with.
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void browse(pathValue);
          }}
        >
          <Input
            value={pathValue}
            onChange={(event) => setPathValue(event.target.value)}
            placeholder="/path/to/project"
            aria-label="Project folder path"
            autoComplete="off"
            spellCheck={false}
            className="h-9 border-[#383838] bg-[#141414] font-mono text-xs text-[#e4e4e4] placeholder:text-[#666666]"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={loading || !pathValue.trim()}
            className="h-9 shrink-0 border-[#3a3a3a] bg-[#252525] text-xs text-[#dcdcdc] hover:bg-[#2f2f2f] hover:text-white"
          >
            Go
          </Button>
        </form>

        <div className="flex h-64 min-h-0 flex-col overflow-hidden rounded-lg border border-[#2e2e2e] bg-[#141414]">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#282828] px-2.5 py-1.5">
            <span
              className="min-w-0 truncate font-mono text-[11px] text-[#8a8a8a]"
              title={listing?.path ?? pathValue}
            >
              {listing?.path ?? pathValue}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!listing?.parent || loading}
              onClick={() => {
                if (listing?.parent) void browse(listing.parent);
              }}
              className="shrink-0 gap-1 text-[11px] text-[#bdbdbd] hover:bg-[#242424] hover:text-white"
            >
              <ArrowUp className="size-3.5" aria-hidden="true" />
              Up
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1.5 scrollbar-subtle">
            {loading ? (
              <div className="flex items-center gap-2 px-2 py-3 text-xs text-[#8a8a8a]">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                Loading folders...
              </div>
            ) : listing && listing.directories.length > 0 ? (
              listing.directories.map((directory) => (
                <button
                  key={directory.path}
                  type="button"
                  onClick={() => void browse(directory.path)}
                  title={directory.path}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-[#cfcfcf] transition-colors hover:bg-[#242424] hover:text-white"
                >
                  <Folder className="size-3.5 shrink-0 text-[#8a8a8a]" aria-hidden="true" />
                  <span className="min-w-0 truncate">{directory.name}</span>
                </button>
              ))
            ) : (
              <p className="px-2 py-3 text-xs text-[#7a7a7a]">
                No subfolders here. You can still use this folder.
              </p>
            )}
          </div>
        </div>

        {error ? (
          <p
            role="alert"
            className="rounded-md border border-[#4a2b2b] bg-[#1e1616] px-3 py-2 text-xs text-[#e59393]"
          >
            {error}
          </p>
        ) : null}

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="text-xs text-[#bdbdbd] hover:bg-[#242424] hover:text-white"
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!pathValue.trim() || submitting}
            onClick={() => void submit()}
            className="gap-1.5 text-xs"
          >
            {submitting ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FolderOpen className="size-3.5" aria-hidden="true" />
            )}
            Use this folder
            <CornerDownRight className="size-3 opacity-60" aria-hidden="true" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
