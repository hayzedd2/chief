import { Check, Circle, LoaderCircle } from 'lucide-react';
import type { PlanStep } from '@/lib/types';
import { cn } from '@/lib/utils';

export function PlanCard({ steps }: { steps: readonly PlanStep[] }) {
  const completed = steps.filter((step) => step.status === 'completed').length;
  const active = steps.find((step) => step.status === 'in_progress');

  return (
    <section
      aria-label="Plan"
      className="rounded-lg border border-[#303030] bg-[#191919] px-3.5 py-3"
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[12px] font-medium tracking-wide text-[#d4d4d4] uppercase">
            Plan
          </span>
          {active ? (
            <span className="truncate text-[12px] text-muted-foreground">{active.step}</span>
          ) : completed === steps.length ? (
            <span className="text-[12px] text-muted-foreground">Completed</span>
          ) : null}
        </div>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {completed}/{steps.length}
        </span>
      </div>
      <ol className="space-y-1.5">
        {steps.map((step, index) => (
          <li key={`${index}-${step.step}`} className="flex items-start gap-2 text-[13px]">
            <span className="mt-0.5 inline-flex shrink-0" aria-hidden="true">
              {step.status === 'completed' ? (
                <Check className="size-3.5 text-[#7fbf8f]" />
              ) : step.status === 'in_progress' ? (
                <LoaderCircle className="size-3.5 animate-spin text-[#c7c7c7]" />
              ) : (
                <Circle className="size-3.5 text-[#5f5f5f]" />
              )}
            </span>
            <span
              className={cn(
                'min-w-0 break-words leading-snug',
                step.status === 'completed'
                  ? 'text-[#8a8a8a] line-through decoration-[#4a4a4a]'
                  : step.status === 'in_progress'
                    ? 'text-[#e4e4e4]'
                    : 'text-[#b0b0b0]',
              )}
            >
              {step.step}
            </span>
            <span className="sr-only">
              {step.status === 'completed'
                ? 'completed'
                : step.status === 'in_progress'
                  ? 'in progress'
                  : 'pending'}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
