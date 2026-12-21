import { CircleAlert, LoaderCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ToolDetailBlock } from '@/components/ToolDetailBlock';
import { formatJson, getStringArg, getToolRenderer } from '@/components/toolRenderers';
import type { ShellInfo, ToolCall } from '@/lib/types';

function isLongText(text: string, maxChars: number, maxLines: number): boolean {
  return text.length > maxChars || text.split('\n').length > maxLines;
}

function shellCommandLine(call: ToolCall): string {
  const raw = call.args;
  if (call.name === 'shell') {
    return getStringArg(raw, 'command') ?? formatJson(raw ?? {});
  }
  const id = getStringArg(raw, 'id') ?? '...';
  if (call.name === 'shell_output') {
    const waitMs =
      typeof raw === 'object' && raw !== null && 'wait_ms' in raw
        ? (raw as { wait_ms?: unknown }).wait_ms
        : undefined;
    return `shell_output ${id}${typeof waitMs === 'number' ? ` ${waitMs}` : ''}`;
  }
  return `shell_stop ${id}`;
}

function ShellCallDetails({
  call,
  shells,
  shellsLoaded,
  onStopShell,
}: {
  call: ToolCall;
  shells?: readonly ShellInfo[];
  shellsLoaded?: boolean;
  onStopShell?: (id: string) => Promise<void>;
}) {
  const command = shellCommandLine(call);
  const result = call.result;
  const renderer = getToolRenderer(call.name);
  const Result = renderer.Result;

  return (
    <div className="overflow-hidden rounded-md border border-[#2d2d2d] bg-[#171717]">
      <div className="flex items-start gap-2 px-3.5 py-3 font-mono text-xs leading-relaxed text-[#e6e6e6]">
        <span className="shrink-0 select-none text-muted-foreground" aria-hidden="true">
          $
        </span>
        <pre className="scrollbar-subtle min-w-0 flex-1 overflow-x-auto break-words whitespace-pre-wrap">
          {command}
        </pre>
      </div>
      <div className="border-t border-[#2d2d2d] bg-[#151515] p-3">
        {result === null ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            Running command...
          </p>
        ) : (
          <Result
            call={call}
            shells={shells}
            shellsLoaded={shellsLoaded}
            onStopShell={onStopShell}
          />
        )}
      </div>
    </div>
  );
}

export function ToolCallDetails({
  call,
  shells,
  shellsLoaded = false,
  onStopShell,
}: {
  call: ToolCall;
  shells?: readonly ShellInfo[];
  shellsLoaded?: boolean;
  onStopShell?: (id: string) => Promise<void>;
}) {
  if (call.name === 'shell' || call.name === 'shell_output' || call.name === 'shell_stop') {
    return (
      <ShellCallDetails
        call={call}
        shells={shells}
        shellsLoaded={shellsLoaded}
        onStopShell={onStopShell}
      />
    );
  }

  const inputText = formatJson(call.args === undefined ? {} : call.args);
  const renderer = getToolRenderer(call.name);
  const Result = renderer.Result;
  const result = call.result;
  const failed =
    call.status === 'error' ||
    call.status === 'denied' ||
    call.status === 'interrupted' ||
    (result !== null && !result.ok);

  return (
    <div className="space-y-3">
      <section>
        <h4 className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          Input
        </h4>
        <ToolDetailBlock long={isLongText(inputText, 700, 14)}>
          <pre className="scrollbar-subtle overflow-x-auto rounded-md border border-border bg-[#171717] p-3 font-mono text-xs leading-relaxed whitespace-pre">
            {inputText}
          </pre>
        </ToolDetailBlock>
      </section>

      <section>
        <h4 className="mb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          Result
        </h4>

        {result === null ? (
          <p className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            Waiting for result...
          </p>
        ) : failed ? (
          <ToolDetailBlock long={isLongText(result.output, 800, 14)}>
            <Alert variant="destructive">
              <CircleAlert aria-hidden="true" />
              <AlertTitle>
                {call.status === 'denied'
                  ? 'Denied'
                  : call.status === 'interrupted'
                    ? 'Interrupted'
                    : 'Error'}
              </AlertTitle>
              <AlertDescription className="break-words whitespace-pre-wrap">
                {result.output}
              </AlertDescription>
            </Alert>
          </ToolDetailBlock>
        ) : (
          <ToolDetailBlock
            long={renderer.isLong ? renderer.isLong(call) : isLongText(result.output, 900, 16)}
          >
            <Result call={call} />
          </ToolDetailBlock>
        )}
      </section>
    </div>
  );
}
