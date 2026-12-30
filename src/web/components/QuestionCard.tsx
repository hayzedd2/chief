import { useState } from 'react';
import { cn } from '@/lib/utils';

interface QuestionCardProps {
  question: string;
  options: readonly string[];
  descriptions?: readonly string[];
  /** True when a later user message already answered this question. */
  answered?: boolean;
  /** True while the current run is still active. */
  active?: boolean;
  onAnswer?: (text: string) => Promise<boolean>;
}

export function QuestionCard({
  question,
  options,
  descriptions,
  answered = false,
  active = false,
  onAnswer,
}: QuestionCardProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finished = answered || submitted;
  const locked = active || finished || submitting;
  const canSubmit =
    !locked &&
    Boolean(onAnswer) &&
    (selectedIndex !== null || answer.trim().length > 0);

  async function submitAnswer() {
    if (!canSubmit || !onAnswer) return;
    const selected = selectedIndex !== null ? options[selectedIndex] ?? '' : '';
    const text = answer.trim() || selected;
    if (!text) return;
    setError(null);
    setSubmitting(true);
    try {
      const ok = await onAnswer(text);
      if (ok) {
        setSubmitted(true);
        setAnswer('');
      } else {
        setError('Could not send your answer. Please try again.');
      }
    } catch {
      setError('Could not send your answer. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Question"
      className="max-w-[640px] rounded-xl border border-[#282828] bg-[#101010] p-3 sm:p-3.5"
    >
      <h3 className="text-[14px] leading-snug font-semibold tracking-[-0.01em] text-[#f0f0f0] break-words sm:text-[15px]">
        {question}
      </h3>

      <div
        role="radiogroup"
        aria-label={question}
        className="mt-2.5 space-y-0.5"
      >
        {options.map((option, index) => {
          const selected = selectedIndex === index;
          const description = descriptions?.[index]?.trim();
          return (
            <button
              key={`${index}-${option}`}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={locked}
              onClick={() => {
                if (locked) return;
                setSelectedIndex(index);
                setAnswer('');
                setError(null);
              }}
              className={cn(
                'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#525252] disabled:cursor-default',
                selected ? 'bg-[#1b1b1b]' : 'hover:bg-[#171717]',
                locked && !selected && 'opacity-60',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border transition-colors',
                  selected
                    ? 'border-[#bdbdbd] bg-[#202020]'
                    : 'border-[#4a4a4a] bg-[#1a1a1a]',
                  locked && 'opacity-60',
                )}
              >
                {selected ? (
                  <span className="size-1.5 rounded-full bg-[#f0f0f0]" />
                ) : null}
              </span>

              <span className="min-w-0 flex-1">
                <span className="block text-[13px] leading-snug font-medium text-[#f0f0f0] break-words sm:text-[14px]">
                  {option}
                </span>
                {description ? (
                  <span className="mt-0.5 block text-[11px] leading-snug text-[#8f8f8f] break-words sm:text-[12px]">
                    {description}
                  </span>
                ) : null}
              </span>

              <span
                aria-hidden="true"
                className={cn(
                  'mt-0.5 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-[4px] bg-[#252525] px-1 text-[10px] leading-none font-medium tabular-nums text-[#b5b5b5]',
                  selected && 'bg-[#303030] text-[#e4e4e4]',
                )}
              >
                {index + 1}
              </span>
            </button>
          );
        })}
      </div>

      {finished ? null : (
        <form
          className="mt-2.5 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitAnswer();
          }}
        >
          <input
            type="text"
            value={answer}
            onChange={(event) => {
              const value = event.target.value;
              setAnswer(value);
              if (value.trim() !== '') setSelectedIndex(null);
              setError(null);
            }}
            disabled={locked}
            placeholder="Type your answer..."
            aria-label="Type your answer"
            autoComplete="off"
            className="h-9 min-w-0 flex-1 rounded-lg border border-[#272727] bg-[#171717] px-3 text-[13px] text-[#ededed] placeholder:text-[#707070] outline-none transition-colors focus:border-[#4a4a4a] disabled:cursor-default disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!canSubmit}
            className="h-9 shrink-0 rounded-lg border border-[#353535] bg-[#242424] px-4 text-[13px] font-medium text-[#f0f0f0] transition-colors hover:bg-[#2e2e2e] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? 'Sending…' : 'Next'}
          </button>
        </form>
      )}

      {error ? (
        <p role="alert" className="mt-1.5 text-[11px] text-[#e59393]">
          {error}
        </p>
      ) : null}
    </section>
  );
}
