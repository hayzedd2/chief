import { useEffect, useRef } from 'react';
import { sessionTitleText } from '@/lib/sessionTitles';
import { cn } from '@/lib/utils';

interface SessionTitleTextProps {
  title: string;
  status: 'pending' | 'done';
  className?: string;
}

/**
 * Render a session title, shimmering the placeholder while pending and fading
 * in a newly arrived title without changing the surrounding layout.
 */
export function SessionTitleText({ title, status, className }: SessionTitleTextProps) {
  const displayTitle = sessionTitleText(title, status);
  const pending = status === 'pending';
  const previousStatusRef = useRef(status);
  const justResolved = previousStatusRef.current === 'pending' && status === 'done';

  useEffect(() => {
    previousStatusRef.current = status;
  }, [status]);

  return (
    <span
      className={cn(
        'min-w-0 truncate',
        pending ? 'shimmer-text' : justResolved && 'title-fade-in',
        className,
      )}
    >
      {displayTitle}
    </span>
  );
}
