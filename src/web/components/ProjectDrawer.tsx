import {
  ChevronRight,
  FileCode2,
  Paperclip,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Sidebar } from '@/components/ui/sidebar';
import { buildFileTree, filterFileTree, type FileTreeNode } from '@/lib/fileTree';
import { highlightToHtml } from '@/lib/highlight';
import { inferLanguageFromPath } from '@/lib/language';
import { cn } from '@/lib/utils';

interface ProjectDrawerProps {
  sessionId?: string | null;
  projectName: string;
  projectRoot: string;
  files: string[];
  attachments: string[];
  onRefresh: () => Promise<string[]>;
  onAttach: (filePath: string) => void;
  onClose: () => void;
}

export function ProjectDrawer({
  sessionId,
  projectName,
  projectRoot,
  files,
  attachments,
  onRefresh,
  onAttach,
  onClose,
}: ProjectDrawerProps) {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const requestSeq = useRef(0);

  useEffect(() => {
    void onRefresh();
  }, [onRefresh]);

  const fullTree = useMemo(() => buildFileTree(files), [files]);
  const isFiltering = filter.trim().length > 0;
  const visibleTree = useMemo(() => filterFileTree(fullTree, filter), [fullTree, filter]);

  const selectedLanguage = useMemo(
    () => (selectedFile ? inferLanguageFromPath(selectedFile) : null),
    [selectedFile],
  );
  const highlightedHtml = useMemo(() => {
    if (fileContent === null || !selectedLanguage) return '';
    return highlightToHtml(fileContent, selectedLanguage.id);
  }, [fileContent, selectedLanguage]);
  const lineNumbers = useMemo(() => {
    if (fileContent === null) return '';
    return Array.from({ length: fileContent.split('\n').length }, (_, index) => index + 1).join(
      '\n',
    );
  }, [fileContent]);

  async function openFile(filePath: string) {
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setSelectedFile(filePath);
    setLoading(true);
    setError(null);

    // Make sure the opened file is visible in the tree once the filter is cleared.
    const segments = filePath.split('/');
    if (segments.length > 1) {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        let current = '';
        for (let index = 0; index < segments.length - 1; index += 1) {
          current = current ? `${current}/${segments[index]}` : segments[index]!;
          next.add(current);
        }
        return next;
      });
    }

    try {
      const params = new URLSearchParams({ path: filePath });
      if (sessionId) {
        params.set('sessionId', sessionId);
      } else if (projectRoot) {
        params.set('projectRoot', projectRoot);
      }
      const response = await fetch(`/file?${params.toString()}`);
      const data = (await response.json()) as { content?: string; error?: string };
      if (seq !== requestSeq.current) return;
      if (!response.ok) {
        throw new Error(data.error || `Failed to read ${filePath}`);
      }
      setFileContent(data.content ?? '');
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setFileContent(null);
      setError(cause instanceof Error ? cause.message : 'Failed to load file.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }

  async function refreshProject() {
    const nextFiles = await onRefresh();
    if (!selectedFile) return;
    if (!nextFiles.includes(selectedFile)) {
      requestSeq.current += 1;
      setSelectedFile(null);
      setFileContent(null);
      setLoading(false);
      setError(null);
      return;
    }
    void openFile(selectedFile);
  }

  function toggleDir(dirPath: string) {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  }

  function renderNodes(nodes: FileTreeNode[], depth: number) {
    return nodes.map((node) => {
      if (node.type === 'directory') {
        const isOpen = isFiltering || expandedDirs.has(node.path);
        return (
          <div key={`dir:${node.path}`}>
            <button
              type="button"
              onClick={() => toggleDir(node.path)}
              aria-expanded={isOpen}
              title={node.path}
              className="flex w-full items-center gap-1.5 py-[5px] pr-2 text-left text-[13px] text-[#c9c9c9] transition-colors hover:bg-[#1f1f1f] hover:text-[#f0f0f0]"
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              <ChevronRight
                className={cn(
                  'size-3.5 shrink-0 text-[#7a7a7a] transition-transform',
                  isOpen && 'rotate-90',
                )}
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">{node.name}</span>
            </button>
            {isOpen ? renderNodes(node.children, depth + 1) : null}
          </div>
        );
      }

      const isSelected = node.path === selectedFile;
      const isAttached = attachments.includes(node.path);
      return (
        <div key={`file:${node.path}`} className="group relative flex items-center">
          <button
            type="button"
            onClick={() => void openFile(node.path)}
            title={node.path}
            aria-current={isSelected ? 'true' : undefined}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2 py-[5px] pr-8 text-left text-[13px] transition-colors',
              isSelected
                ? 'bg-[#262626] text-[#f0f0f0]'
                : 'text-[#bdbdbd] hover:bg-[#1f1f1f] hover:text-[#f0f0f0]',
            )}
            style={{ paddingLeft: 8 + depth * 12 + 2 }}
          >
            <FileTypeIcon path={node.path} className="size-4" />
            <span className="min-w-0 truncate">{node.name}</span>
          </button>
          <button
            type="button"
            onClick={() => onAttach(node.path)}
            disabled={isAttached}
            title={isAttached ? 'Already attached' : 'Attach to chat'}
            aria-label={`Attach ${node.path} to chat`}
            className={cn(
              'absolute right-1.5 inline-flex size-6 shrink-0 items-center justify-center text-[#8a8a8a] transition-colors hover:text-[#f0f0f0] focus-visible:opacity-100',
              isAttached
                ? 'cursor-default text-[#4ade80] opacity-100'
                : 'opacity-0 group-hover:opacity-100 hover:bg-[#2f2f2f]',
            )}
          >
            <Paperclip className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      );
    });
  }

  const isSelectedAttached = selectedFile !== null && attachments.includes(selectedFile);

  return (
    <Sidebar
      side="right"
      collapsible="none"
      aria-label="Project files"
      className="!h-full !w-full min-h-0 min-w-0 flex-1 border-l-0 bg-[#161616] text-[#e4e4e4]"
    >
      <ResizablePanelGroup orientation="horizontal" className="h-full min-h-0 w-full">
        {/* File tree pane */}
        <ResizablePanel
          id="project-tree"
          defaultSize="36"
          minSize="22"
          maxSize="55"
          className="flex min-h-0 min-w-0 flex-col"
          style={{ overflow: 'hidden' }}
        >
          <div className="flex h-full min-h-0 flex-col">
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#242424] px-3">
              <span
                title={projectRoot || projectName}
                className="min-w-0 truncate text-[13px] font-semibold text-[#e8e8e8]"
              >
                {projectName || 'project'}
              </span>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => void refreshProject()}
                  title="Refresh files"
                  aria-label="Refresh files"
                  className="inline-flex size-6 items-center justify-center text-[#8a8a8a] transition-colors hover:bg-[#242424] hover:text-[#e4e4e4]"
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  title="Close panel"
                  aria-label="Close panel"
                  className="inline-flex size-6 items-center justify-center text-[#8a8a8a] transition-colors hover:bg-[#242424] hover:text-[#e4e4e4]"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 border-b border-[#242424] px-3 py-2">
              <Search className="size-3.5 shrink-0 text-[#707070]" aria-hidden="true" />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setFilter('');
                }}
                placeholder="Filter files"
                aria-label="Filter project files"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[#e4e4e4] placeholder:text-[#777777] focus:outline-none"
              />
              {filter ? (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  title="Clear filter"
                  aria-label="Clear filter"
                  className="inline-flex size-5 shrink-0 items-center justify-center text-[#777777] transition-colors hover:text-[#e4e4e4]"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto py-1.5 scrollbar-subtle">
              {visibleTree.length === 0 ? (
                <div className="px-3 py-4 text-xs text-muted-foreground">
                  {files.length === 0 ? 'No files in the project yet.' : 'No matching files.'}
                </div>
              ) : (
                renderNodes(visibleTree, 0)
              )}
            </div>
          </div>
        </ResizablePanel>

        <ResizableHandle className="w-px bg-[#242424] after:w-1.5 hover:bg-[#4a4a4a] data-[separator=active]:bg-[#5a5a5a]" />

        {/* File editor pane */}
        <ResizablePanel
          id="project-editor"
          defaultSize="64"
          minSize="45"
          className="flex min-h-0 min-w-0 flex-col"
          style={{ overflow: 'hidden' }}
        >
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#242424] px-3">
              <div
                className="min-w-0 truncate font-mono text-[12px] text-[#d4d4d4]"
                title={selectedFile ?? undefined}
              >
                {selectedFile ?? ''}
              </div>
              {selectedFile ? (
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onAttach(selectedFile)}
                    disabled={isSelectedAttached}
                    title={isSelectedAttached ? 'Already attached' : 'Attach to chat'}
                    aria-label={`Attach ${selectedFile} to chat`}
                    className={cn(
                      'inline-flex size-6 items-center justify-center transition-colors disabled:cursor-default',
                      isSelectedAttached
                        ? 'text-[#4ade80]'
                        : 'text-[#8a8a8a] hover:bg-[#242424] hover:text-[#e4e4e4]',
                    )}
                  >
                    <Paperclip className="size-3.5" aria-hidden="true" />
                  </button>
                  {fileContent !== null ? (
                    <CopyButton text={fileContent} tooltip="Copy file contents" />
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-auto scrollbar-subtle">
              {!selectedFile ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-muted-foreground">
                  <FileCode2 className="size-5 text-[#5a5a5a]" aria-hidden="true" />
                  <p>Select a file from the tree to view its contents.</p>
                  <p className="text-[#6d6d6d]">
                    Click the paperclip to attach a file as chat context.
                  </p>
                </div>
              ) : loading ? (
                <p className="px-4 py-4 text-xs text-muted-foreground">Loading {selectedFile}...</p>
              ) : error ? (
                <div className="p-4">
                  <p className="border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
                    {error}
                  </p>
                </div>
              ) : fileContent !== null ? (
                <div className="flex min-h-full min-w-max font-mono text-[13px] leading-6 [tab-size:4]">
                  <pre
                    aria-hidden="true"
                    className="sticky left-0 z-10 shrink-0 border-r border-[#242424] bg-[#161616] px-3 py-4 text-right text-[#5c5c5c] select-none"
                  >
                    {lineNumbers}
                  </pre>
                  <pre className="min-w-0 flex-1 px-4 py-4">
                    <code
                      className="hljs block bg-transparent p-0 font-mono text-[13px] leading-6"
                      dangerouslySetInnerHTML={{ __html: highlightedHtml }}
                    />
                  </pre>
                </div>
              ) : null}
            </div>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </Sidebar>
  );
}
