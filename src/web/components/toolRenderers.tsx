import { File, FilePlus2, Folder, Link2, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { CodeBlock } from '@/components/CodeBlock';
import { DiffBlock } from '@/components/DiffBlock';
import { ShellResult } from '@/components/ShellResult';
import { buildUnifiedDiff, countDiffRows } from '@/lib/diff';
import { inferLanguageFromPath } from '@/lib/language';
import type { ShellInfo, ToolCall } from '@/lib/types';

export function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function compactJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read a string field from a tool's parsed arguments. */
export function getStringArg(args: unknown, key: string): string | undefined {
  if (!isRecord(args)) return undefined;
  const value = args[key];
  return typeof value === 'string' ? value : undefined;
}

const stringArg = getStringArg;

/** Short mono summary for a call row; full value is shown in a tooltip. */
export function summarizeToolCall(call: ToolCall): string {
  const command = stringArg(call.args, 'command');
  if (command !== undefined) return command.replace(/\s+/g, ' ').trim();
  const path = stringArg(call.args, 'path');
  if (path && path.trim() !== '') return path;
  const id = stringArg(call.args, 'id');
  if (id && id.trim() !== '') return id;
  if (call.args === undefined) return '';
  return compactJson(call.args);
}

function lineCount(content: string): number {
  if (content === '') return 0;
  return content.replace(/\n$/, '').split('\n').length;
}

function ReadFileResult({ call }: ToolRendererProps) {
  const path = stringArg(call.args, 'path') ?? 'file';
  const output = call.result?.output ?? '';
  return (
    <div className="space-y-1.5">
      <div className="font-mono text-xs text-muted-foreground">{path}</div>
      <CodeBlock
        code={output}
        language={inferLanguageFromPath(path)}
        showLineNumbers
      />
    </div>
  );
}

function listDirEntries(output: string): string[] {
  if (output === '' || output === 'Directory is empty.') return [];
  return output.split('\n').filter((line) => line.length > 0);
}

function ListDirResult({ call }: ToolRendererProps) {
  const output = call.result?.output ?? '';
  const entries = listDirEntries(output);

  if (entries.length === 0) {
    return (
      <p className="rounded-md border border-border bg-[#171717] px-3 py-2 text-xs text-muted-foreground">
        {output || 'Directory is empty.'}
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border overflow-hidden rounded-md border border-border bg-[#171717]">
      {entries.map((entry) => {
        const isDirectory = entry.endsWith('/');
        const isSymlink = entry.endsWith('@');
        const name = isDirectory || isSymlink ? entry.slice(0, -1) : entry;
        const Icon = isDirectory ? Folder : isSymlink ? Link2 : File;
        return (
          <li
            key={entry}
            className="flex items-center gap-2 px-3 py-1.5 font-mono text-xs text-foreground"
          >
            <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-all">{name}</span>
          </li>
        );
      })}
    </ul>
  );
}

function WriteFileResult({ call }: ToolRendererProps) {
  const path = stringArg(call.args, 'path') ?? 'file';
  const content = stringArg(call.args, 'content') ?? '';
  const lines = lineCount(content);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <FilePlus2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="font-mono text-foreground">{path}</span>
        <span className="text-muted-foreground">
          · {lines} {lines === 1 ? 'line' : 'lines'}
        </span>
      </div>
      <CodeBlock code={content} language={inferLanguageFromPath(path)} />
      {call.result?.output ? (
        <p className="text-xs text-muted-foreground">{call.result.output}</p>
      ) : null}
    </div>
  );
}

function EditFileResult({ call }: ToolRendererProps) {
  const path = stringArg(call.args, 'path');
  const oldText = stringArg(call.args, 'old');
  const newText = stringArg(call.args, 'new');

  if (path === undefined || oldText === undefined || newText === undefined) {
    return <GenericResult call={call} />;
  }

  return (
    <div className="space-y-2">
      <DiffBlock path={path} oldText={oldText} newText={newText} />
      {call.result?.output ? (
        <p className="text-xs text-muted-foreground">{call.result.output}</p>
      ) : null}
    </div>
  );
}

function DeletePathResult({ call }: ToolRendererProps) {
  const path = stringArg(call.args, 'path') ?? 'path';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 font-mono text-xs">
        <Trash2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 break-all text-foreground">{path}</span>
      </div>
      {call.result?.output ? (
        <p className="text-xs text-muted-foreground">{call.result.output}</p>
      ) : null}
    </div>
  );
}

function GenericResult({ call }: ToolRendererProps) {
  return (
    <pre className="scrollbar-subtle rounded-md border border-border bg-[#171717] p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
      {call.result?.output ?? ''}
    </pre>
  );
}

export interface ToolRendererProps {
  call: ToolCall;
  shells?: readonly ShellInfo[];
  shellsLoaded?: boolean;
  onStopShell?: (id: string) => Promise<void>;
}

export interface ToolRenderer {
  /** Renders a successful result body. Failed results use the Alert path. */
  Result: (props: ToolRendererProps) => ReactNode;
  /** Whether the result should offer a "Show more" control. */
  isLong?: (call: ToolCall) => boolean;
}

const genericLong = (call: ToolCall): boolean => {
  const output = call.result?.output ?? '';
  return output.length > 900 || output.split('\n').length > 16;
};

export const genericToolRenderer: ToolRenderer = {
  Result: GenericResult,
  isLong: genericLong,
};

/**
 * Per-tool result renderers keyed by tool name. Unknown or future tools
 * (shell, MCP, ...) fall back to the generic JSON + plain text renderer.
 */
export const toolRenderers: Record<string, ToolRenderer> = {
  read_file: {
    Result: ReadFileResult,
    isLong: (call) => {
      const output = call.result?.output ?? '';
      return output.length > 1500 || output.split('\n').length > 22;
    },
  },
  list_dir: {
    Result: ListDirResult,
    isLong: (call) => listDirEntries(call.result?.output ?? '').length > 16,
  },
  write_file: {
    Result: WriteFileResult,
    isLong: (call) => {
      const content = stringArg(call.args, 'content') ?? '';
      return (
        content.length > 1500 ||
        lineCount(content) > 22 ||
        (call.result?.output.length ?? 0) > 900
      );
    },
  },
  edit_file: {
    Result: EditFileResult,
    isLong: (call) => {
      const oldText = stringArg(call.args, 'old');
      const newText = stringArg(call.args, 'new');
      if (oldText === undefined || newText === undefined) return genericLong(call);
      return countDiffRows(buildUnifiedDiff(oldText, newText)) > 24;
    },
  },
  delete_path: {
    Result: DeletePathResult,
  },
  shell: {
    Result: ShellResult,
  },
  shell_output: {
    Result: ShellResult,
  },
  shell_stop: {
    Result: ShellResult,
  },
};

export function getToolRenderer(name: string): ToolRenderer {
  return toolRenderers[name] ?? genericToolRenderer;
}
