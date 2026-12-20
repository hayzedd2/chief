import { useEffect, useRef, useState } from 'react';
import { CodeBlock } from '@/components/CodeBlock';
import { DiffBlock } from '@/components/DiffBlock';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { getStringArg } from '@/components/toolRenderers';
import { toolDisplayName } from '@/lib/grouping';
import { inferLanguageFromPath } from '@/lib/language';
import type { PermissionDecider, PermissionDecision, ToolCall } from '@/lib/types';

interface PermissionCardProps {
  call: ToolCall;
  onDecision: PermissionDecider;
  /** When true, omits the duplicate file/tool header because the parent row already shows it. */
  embedded?: boolean;
}

function PermissionPreview({ call, path }: { call: ToolCall; path?: string }) {
  const preview = call.permission?.preview ?? '';

  if (call.name === 'edit_file' && path) {
    const oldText = getStringArg(call.args, 'old');
    const newText = getStringArg(call.args, 'new');
    if (oldText !== undefined && newText !== undefined) {
      return (
        <div className="scrollbar-subtle max-h-72 overflow-auto rounded-lg">
          <DiffBlock path={path} oldText={oldText} newText={newText} />
        </div>
      );
    }
  }

  if (call.name === 'write_file') {
    const content = getStringArg(call.args, 'content');
    if (content !== undefined) {
      return (
        <CodeBlock
          code={content}
          language={inferLanguageFromPath(path ?? '')}
          maxHeightClass="max-h-64"
        />
      );
    }
  }

  return (
    <pre className="scrollbar-subtle max-h-64 overflow-auto rounded-lg border border-border bg-[#171717] p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/90">
      {preview || 'No preview available.'}
    </pre>
  );
}

export function PermissionCard({
  call,
  onDecision,
  embedded = false,
}: PermissionCardProps) {
  const [submitting, setSubmitting] = useState<PermissionDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const path = getStringArg(call.args, 'path');
  const previewHeader = call.permission?.preview.split('\n')[0]?.trim();
  const target = path || previewHeader || 'Unknown target';
  const displayName = toolDisplayName(call.name).toLowerCase();
  const busy = submitting !== null;
  const rememberId = `remember-permission-${call.id}`;

  async function submit(decision: PermissionDecision) {
    if (busy) return;
    setSubmitting(decision);
    setError(null);
    try {
      await onDecision(
        call.id,
        decision,
        decision === 'allow_always' && remember ? { remember: true } : undefined,
      );
    } catch (cause) {
      if (!mountedRef.current) return;
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : 'Could not submit permission decision.',
      );
      setSubmitting(null);
    }
  }

  return (
    <div
      role="group"
      aria-label={`Permission required for ${call.name}`}
      aria-busy={busy}
      className={
        embedded
          ? 'space-y-2.5'
          : 'my-1 overflow-hidden rounded-lg border border-[#303030] bg-[#181818]'
      }
    >
      {!embedded ? (
        <div className="flex items-baseline justify-between gap-3 border-b border-[#262626] px-3 py-2">
          <span className="text-[13px] font-medium text-[#e6e6e6]">
            Allow {displayName}?
          </span>
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
            {target}
          </span>
        </div>
      ) : null}

      <div className={embedded ? 'space-y-2' : 'space-y-2 p-2.5'}>
        <PermissionPreview call={call} path={path} />
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      <div
        className={
          embedded
            ? 'space-y-2 pt-0.5'
            : 'space-y-2 border-t border-[#262626] px-3 py-2'
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void submit('allow_once')}
          >
            {submitting === 'allow_once' ? 'Allowing…' : 'Allow once'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void submit('allow_always')}
          >
            {submitting === 'allow_always' ? 'Allowing…' : 'Always allow'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void submit('deny')}
            className="ml-auto text-muted-foreground hover:bg-destructive/15 hover:text-[#e56b73]"
          >
            {submitting === 'deny' ? 'Denying…' : 'Deny'}
          </Button>
        </div>

        <label
          htmlFor={rememberId}
          className="flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none"
          title="Persist this tool permission across restarts and new sessions."
        >
          <Checkbox
            id={rememberId}
            checked={remember}
            onCheckedChange={(checked) => setRemember(checked === true)}
            disabled={busy}
          />
          <span>Remember “Always allow” for future sessions</span>
        </label>
      </div>
    </div>
  );
}
