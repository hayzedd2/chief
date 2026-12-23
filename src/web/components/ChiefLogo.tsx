import { cn } from '@/lib/utils';

export function ChiefLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      role="img"
      aria-label="Chief"
      className={cn('shrink-0', className)}
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M18 14H46L56 24V48L46 58H18L8 48V24L18 14ZM21 28H29V36H21V28ZM35 28H43V36H35V28ZM24 43H40V47H24V43Z"
      />
      <path fill="currentColor" d="M30 8H34V14H30V8Z" />
      <path fill="#4ADE80" d="M27 4H37V8H27V4Z" />
    </svg>
  );
}
