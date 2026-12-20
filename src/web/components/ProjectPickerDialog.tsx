import { ChevronRight, LoaderCircle, Plus, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import type { SwitchProjectResult } from '@/lib/chat';
import { projectNameFromPath } from '@/lib/project';
import { cn } from '@/lib/utils';

interface ProjectPickerDialogProps {
  open: boolean;
  currentRoot: string;
  projects: string[];
  onOpenChange: (open: boolean) => void;
  onSelect: (path: string) => Promise<SwitchProjectResult>;
  onAddProject: () => Promise<SwitchProjectResult>;
}

export function ProjectPickerDialog({
  open,
  currentRoot,
  projects,
  onOpenChange,
  onSelect,
  onAddProject,
}: ProjectPickerDialogProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    setBusy(false);
    setError(null);
  }, [open]);

  const filteredProjects = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return projects;
    return projects.filter((root) => {
      const name = projectNameFromPath(root) || root;
      return (
        name.toLowerCase().includes(needle) ||
        root.toLowerCase().includes(needle)
      );
    });
  }, [projects, query]);

  const activeIndex = Math.min(
    selectedIndex,
    Math.max(filteredProjects.length - 1, 0),
  );

  const chooseProject = useCallback(
    async (root: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      const result = await onSelect(root);
      setBusy(false);
      if (result.canceled) return;
      if (!result.ok) {
        setError(result.error || 'Could not switch project.');
        return;
      }
      onOpenChange(false);
    },
    [busy, onOpenChange, onSelect],
  );

  const addProject = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await onAddProject();
    setBusy(false);
    if (result.canceled) return;
    if (!result.ok) {
      setError(result.error || 'Could not add project.');
      return;
    }
    onOpenChange(false);
  }, [busy, onAddProject, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[9vh] max-h-[82vh] w-[calc(100%-2rem)] max-w-[700px] translate-y-0 gap-0 overflow-hidden rounded-xl border border-[#2a2a2a] bg-[#101010] p-0 text-[#e4e4e4] shadow-2xl"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
            event.preventDefault();
            void addProject();
          }
        }}
      >
        <DialogTitle className="sr-only">Select project</DialogTitle>
        <DialogDescription className="sr-only">
          Search recent projects or add a project folder.
        </DialogDescription>

        <div className="flex shrink-0 items-center gap-3 border-b border-[#242424] px-4 py-3.5">
          <Search className="size-4 shrink-0 text-[#7f7f7f]" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSelectedIndex(() =>
                  filteredProjects.length === 0
                    ? 0
                    : (activeIndex + 1) % filteredProjects.length,
                );
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSelectedIndex(() =>
                  filteredProjects.length === 0
                    ? 0
                    : (activeIndex - 1 + filteredProjects.length) %
                      filteredProjects.length,
                );
              } else if (event.key === 'Enter') {
                const chosen = filteredProjects[activeIndex];
                if (chosen) {
                  event.preventDefault();
                  void chooseProject(chosen);
                }
              }
            }}
            placeholder="Search projects"
            aria-label="Search projects"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[#ededed] placeholder:text-[#8a8a8a] focus:outline-none"
          />
        </div>

        <div className="min-h-[180px] min-w-0 flex-1 overflow-y-auto p-2 scrollbar-subtle">
          {filteredProjects.length === 0 ? (
            <div className="flex h-full min-h-[164px] items-center justify-center px-4 text-center text-xs text-[#7f7f7f]">
              No projects match “{query.trim()}”.
            </div>
          ) : (
            <div role="listbox" aria-label="Projects" className="flex flex-col gap-0.5">
              {filteredProjects.map((root, index) => {
                const name = projectNameFromPath(root) || root;
                const isSelected = index === activeIndex;
                const isCurrent = root === currentRoot;
                return (
                  <button
                    key={root}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-current={isCurrent ? 'true' : undefined}
                    disabled={busy}
                    title={root}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => void chooseProject(root)}
                    className={cn(
                      'group flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors disabled:cursor-default disabled:opacity-60',
                      isSelected ? 'bg-[#1c1c1c]' : 'hover:bg-[#181818]',
                    )}
                  >
                    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-[#2b2b2b] text-[11px] font-semibold text-[#e6e6e6]">
                      {name.charAt(0).toUpperCase()}
                    </span>
                    <span className="flex min-w-0 flex-1 items-baseline gap-2">
                      <span className="max-w-[45%] shrink-0 truncate text-[14px] font-medium text-[#f0f0f0]">
                        {name}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-[#7d7d7d]">
                        {root}
                      </span>
                    </span>
                    {isCurrent ? <span className="sr-only">Current project</span> : null}
                    <ChevronRight
                      className="size-4 shrink-0 text-[#555555] transition-colors group-hover:text-[#8a8a8a]"
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-[#242424] p-2">
          {error ? (
            <p
              role="alert"
              className="mx-1 mb-2 rounded-md border border-[#4a2b2b] bg-[#1e1616] px-3 py-2 text-xs text-[#e59393]"
            >
              {error}
            </p>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void addProject()}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[14px] text-[#ededed] transition-colors hover:bg-[#1c1c1c] disabled:cursor-default disabled:opacity-60"
          >
            {busy ? (
              <LoaderCircle className="size-4 shrink-0 animate-spin text-[#9a9a9a]" aria-hidden="true" />
            ) : (
              <Plus className="size-4 shrink-0 text-[#9a9a9a]" aria-hidden="true" />
            )}
            <span className="flex-1">{busy ? 'Opening...' : 'Add project'}</span>
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-[#8a8a8a]" aria-hidden="true">
              <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-[#2f2f2f] bg-[#1a1a1a] px-1 font-sans">
                ⌘
              </kbd>
              <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-[#2f2f2f] bg-[#1a1a1a] px-1 font-sans">
                O
              </kbd>
            </span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
