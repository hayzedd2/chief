import { SidebarTrigger, useSidebar } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

/**
 * Shows the sidebar toggle in the main content only when the desktop sidebar
 * is collapsed off-canvas (or on mobile, where the sidebar is a sheet).
 */
export function SidebarRevealTrigger({ className }: { className?: string }) {
  const { state, isMobile } = useSidebar();
  if (!isMobile && state !== 'collapsed') return null;

  return <SidebarTrigger className={cn(className)} />;
}
