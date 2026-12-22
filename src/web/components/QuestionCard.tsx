import { CircleHelp } from 'lucide-react';

export function QuestionCard({
  question,
  options,
}: {
  question: string;
  options: readonly string[];
}) {
  return (
    <section
      aria-label="Question"
      className="rounded-lg border border-[#303030] bg-[#191919] px-3.5 py-3"
    >
      <div className="mb-2 flex items-center gap-2">
        <CircleHelp className="size-3.5 shrink-0 text-[#b7b7b7]" aria-hidden="true" />
        <span className="text-[12px] font-medium tracking-wide text-[#d4d4d4] uppercase">
          Question
        </span>
      </div>
      <p className="text-[13px] leading-snug text-[#e4e4e4]">{question}</p>
      <ol className="mt-2 space-y-1">
        {options.map((option, index) => (
          <li key={`${index}-${option}`} className="flex gap-2 text-[13px] text-[#b8b8b8]">
            <span className="font-mono text-[11px] text-muted-foreground">{index + 1}.</span>
            <span className="min-w-0 break-words">{option}</span>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-[11px] text-muted-foreground">Reply in the composer below.</p>
    </section>
  );
}
