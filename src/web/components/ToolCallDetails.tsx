import { CircleAlert, LoaderCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ToolDetailBlock } from '@/components/ToolDetailBlock';
import { formatJson, getStringArg, getToolRenderer } from '@/components/toolRenderers';
import type { ToolCall } from '@/lib/types';

function isLongText(text: string, maxChars: number, maxLines: number): boolean {
  return text.length > maxChars || text.split('\n').length > maxLines;
}

function ShellCallDetails({ call }: { call: ToolCall }) {
  const command = getStringArg(call.args, 'command') ?? formatJson(call.args ?? {});
  const result = call.result;
  const failed =
    call.status === 'error' ||
    call.status === 'denied' ||
    (call.status !== 'interrupted' && result !== null && !result.ok);

  return (
    <div className="overflow-hidden rounded-md border border-[#2d2d2d] bg-[#171717]">
      <pre className="scrollbar-subtle overflow-x-auto px-3.5 py-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#e6e6e6]">
        {command}
      </pre>
      <div className="border-t border-[#2d2d2d] bg-[#151515]">
        {result === null ? (
          <p className="flex items-center gap-2 px-3.5 py-2.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            Running command...
          </p>
        ) : (
          <ToolDetailBlock long={isLongText(result.output, failed ? 800 : 900, failed ? 14 : 16)}>
            <pre
              className={
                failed
                  ? 'px-3.5 py-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#e59393]'
                  : 'px-3.5 py-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#bdbdbd]'
              }
            >
              {result.output}
            </pre>
          </ToolDetailBlock>
        )}
      </div>
    </div>
  );
}

export function ToolCallDetails({ call }: { call: ToolCall }) {
  if (call.name === 'shell') {
    return <ShellCallDetails call={call} />;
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
