import { ChartNoAxesColumn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import {
  isCacheMiss,
  isSlowCall,
  parseModelCallDetail,
  type ModelCallRow,
} from '@/lib/modelCalls';
import { cn } from '@/lib/utils';

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error) return body.error;
  } catch {
    // Fall through to the generic message.
  }
  return 'Could not load model calls.';
}

export function ModelCallsDrawer({ sessionId }: { sessionId?: string | null }) {
  const [open, setOpen] = useState(false);
  const [calls, setCalls] = useState<ModelCallRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !sessionId) return;
    const controller = new AbortController();
    setCalls([]);
    setError('');
    setLoading(true);

    fetch(`/sessions/${encodeURIComponent(sessionId)}/model-calls`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readErrorMessage(response));
        return (await response.json()) as ModelCallRow[];
      })
      .then((rows) => {
        if (controller.signal.aborted) return;
        setCalls(Array.isArray(rows) ? rows : []);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setCalls([]);
        setError(cause instanceof Error ? cause.message : 'Could not load model calls.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [open, sessionId]);

  if (!sessionId) return null;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Inspect recent model calls"
          aria-label="Model debug"
          className="rounded-none text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]"
        >
          <ChartNoAxesColumn className="size-4" aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Model calls</SheetTitle>
          <SheetDescription>Recent run and title requests for this session.</SheetDescription>
        </SheetHeader>
        <div className="space-y-3 px-4 pb-4">
          {loading && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading model calls…
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {!loading && !error && calls.length === 0 && (
            <p className="text-sm text-muted-foreground">No recorded calls.</p>
          )}
          {!loading &&
            !error &&
            calls.map((call) => {
              const detail = parseModelCallDetail(call.detail);
              const cacheMiss = isCacheMiss(call, detail);
              const slow = isSlowCall(call);
              const flagged = cacheMiss || slow;
              const detailText = detail
                ? JSON.stringify(detail, null, 2)
                : call.detail?.trim();
              return (
                <div
                  key={call.id}
                  className={cn(
                    'rounded-md border p-3',
                    flagged ? 'border-amber-500/50' : 'border-border',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-medium capitalize text-foreground">{call.kind}</span>
                    <span className="text-muted-foreground">·</span>
                    <span
                      className={cn(
                        'font-medium',
                        flagged ? 'text-amber-400' : 'text-foreground',
                      )}
                    >
                      {call.outcome ?? 'unknown'}
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span className="tabular-nums text-muted-foreground">
                      {call.duration_ms ?? '—'} ms
                    </span>
                    {cacheMiss && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-400">
                        cache miss
                      </span>
                    )}
                    {slow && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-400">
                        slow
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">{call.created_at}</div>
                  {detailText && (
                    <pre className="mt-2 whitespace-pre-wrap break-all rounded bg-muted/50 p-2 text-xs text-muted-foreground">
                      {detailText}
                    </pre>
                  )}
                </div>
              );
            })}
        </div>
      </SheetContent>
    </Sheet>
  );
}
