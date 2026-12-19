import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface ToolDetailBlockProps {
  children: ReactNode;
  long?: boolean;
  className?: string;
}

/**
 * Scrollable block for tool input/result content. Content is always capped by
 * a max height; long content starts shorter and offers "Show more".
 */
export function ToolDetailBlock({ children, long = false, className }: ToolDetailBlockProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={className}>
      <div
        className={cn(
          'scrollbar-subtle overflow-auto',
          long && !expanded ? 'max-h-52' : 'max-h-[28rem]',
        )}
      >
        {children}
      </div>
      {long ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="-ml-2 mt-1 text-muted-foreground hover:text-foreground"
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      ) : null}
    </div>
  );
}
