import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useCopy } from '@/hooks/useCopy';
import { cn } from '@/lib/utils';

interface CopyButtonProps {
  text: string;
  /** When omitted the button is icon-only and uses `tooltip` as its label. */
  label?: string;
  tooltip?: string;
  className?: string;
}

export function CopyButton({ text, label, tooltip, className }: CopyButtonProps) {
  const { copied, copy } = useCopy();
  const accessibleLabel = label ?? tooltip ?? 'Copy';

  const button = (
    <Button
      type="button"
      variant="ghost"
      size={label ? 'xs' : 'icon-xs'}
      onClick={() => void copy(text)}
      aria-label={label ? undefined : accessibleLabel}
      className={cn(
        'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
        className,
      )}
    >
      {copied ? (
        <Check className="size-3.5" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5" aria-hidden="true" />
      )}
      {label ? <span>{copied ? 'Copied' : label}</span> : null}
      {label ? <span className="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span> : null}
    </Button>
  );

  if (!tooltip) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top">{copied ? 'Copied' : tooltip}</TooltipContent>
    </Tooltip>
  );
}
