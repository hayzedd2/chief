import { ArrowUp } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface ComposerProps {
  model: string;
  active: boolean;
  onSend: (text: string) => void;
  autoFocus?: boolean;
}

export function Composer({ model, active, onSend, autoFocus = false }: ComposerProps) {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canSend = value.trim().length > 0 && !active;

  function submit() {
    const text = value.trim();
    if (!text || active) return;
    setValue('');
    onSend(text);
    textareaRef.current?.focus();
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className={cn(
        'rounded-2xl border border-border bg-card/70 shadow-sm transition-[border-color,box-shadow] focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/25',
      )}
    >
      <Textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            submit();
          }
        }}
        placeholder="Message Chief..."
        aria-label="Message Chief"
        rows={1}
        autoFocus={autoFocus}
        className="max-h-48 min-h-[52px] resize-none overflow-y-auto border-0 bg-transparent px-4 pt-4 pb-2 text-base leading-relaxed shadow-none focus-visible:border-transparent focus-visible:ring-0 disabled:bg-transparent dark:bg-transparent md:text-sm"
      />
      <div className="flex items-center gap-3 px-4 pt-1 pb-3">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={model}>
          {model}
        </span>
        <Button
          type="submit"
          size="icon"
          disabled={!canSend}
          aria-label="Send message"
          className="size-8 shrink-0 rounded-lg"
        >
          <ArrowUp className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}
