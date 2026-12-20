import { FileCode2, Paperclip, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CodeBlock } from '@/components/CodeBlock';
import { inferLanguageFromPath } from '@/lib/language';
import { cn } from '@/lib/utils';

interface WorkspaceDrawerProps {
  workspaceName: string;
  workspace: string;
  files: string[];
  attachments: string[];
  onRefresh: () => Promise<string[]>;
  onAttach: (filePath: string) => void;
  onClose: () => void;
}

export function WorkspaceDrawer({
  workspaceName,
  workspace,
  files,
  attachments,
  onRefresh,
  onAttach,
  onClose,
}: WorkspaceDrawerProps) {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void onRefresh();
  }, [onRefresh]);

  async function openFile(filePath: string) {
    setSelectedFile(filePath);
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/file?path=${encodeURIComponent(filePath)}`);
      const data = (await response.json()) as { content?: string; error?: string };
      if (!response.ok) {
        throw new Error(data.error || `Failed to read ${filePath}`);
      }
      setFileContent(data.content ?? '');
    } catch (cause) {
      setFileContent(null);
      setError(cause instanceof Error ? cause.message : 'Failed to load file.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <aside
      aria-label="Workspace files"
      className="flex h-full w-80 shrink-0 flex-col border-l border-[#242424] bg-[#161616] max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-40 max-md:w-full max-md:max-w-sm"
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#242424] px-3">
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-[#e4e4e4]">{workspaceName}</div>
          {workspace ? (
            <div className="truncate font-mono text-[10px] text-[#707070]" title={workspace}>
              {workspace}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void onRefresh()}
            title="Refresh files"
            aria-label="Refresh files"
            className="inline-flex size-6 items-center justify-center rounded-md text-[#8a8a8a] hover:bg-[#242424] hover:text-[#e4e4e4]"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close panel"
            aria-label="Close panel"
            className="inline-flex size-6 items-center justify-center rounded-md text-[#8a8a8a] hover:bg-[#242424] hover:text-[#e4e4e4]"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="max-h-56 overflow-y-auto border-b border-[#242424] scrollbar-subtle">
          {files.length === 0 ? (
            <div className="px-3 py-4 text-xs text-muted-foreground">
              No files inside workspace yet.
            </div>
          ) : (
            <ul className="divide-y divide-[#202020]">
              {files.map((file) => {
                const isSelected = file === selectedFile;
                const isAttached = attachments.includes(file);
                return (
                  <li key={file} className="flex items-center">
                    <button
                      type="button"
                      onClick={() => void openFile(file)}
                      className={cn(
                        'flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left font-mono text-xs transition-colors',
                        isSelected
                          ? 'bg-[#242424] text-foreground'
                          : 'text-[#bdbdbd] hover:bg-[#1e1e1e] hover:text-foreground',
                      )}
                    >
                      <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 truncate">{file}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onAttach(file)}
                      disabled={isAttached}
                      title={isAttached ? 'Already attached' : 'Attach to chat'}
                      aria-label={`Attach ${file} to chat`}
                      className={cn(
                        'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-[#7a7a7a] transition-colors',
                        isAttached
                          ? 'cursor-default text-[#4ade80]'
                          : 'hover:bg-[#242424] hover:text-foreground',
                      )}
                    >
                      <Paperclip className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3 scrollbar-subtle">
          {!selectedFile ? (
            <p className="text-xs text-muted-foreground">
              Select a file above to inspect its contents, or click the clip icon to attach it as context.
            </p>
          ) : loading ? (
            <p className="text-xs text-muted-foreground">Loading {selectedFile}...</p>
          ) : error ? (
            <p className="border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
              {error}
            </p>
          ) : fileContent !== null ? (
            <div className="space-y-2">
              <div className="truncate font-mono text-[11px] text-muted-foreground">
                {selectedFile}
              </div>
              <CodeBlock
                code={fileContent}
                language={inferLanguageFromPath(selectedFile)}
                showLineNumbers
              />
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
