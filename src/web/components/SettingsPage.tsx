import { ArrowLeft, Settings2, Wrench } from 'lucide-react';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface SettingsPageProps {
  onBackToChat: () => void;
}

/**
 * Placeholder settings page. The route and navigation exist now so settings
 * can be filled in later without changing the sidebar or app shell.
 */
export function SettingsPage({ onBackToChat }: SettingsPageProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#141414]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[#242424] bg-[#141414] px-3">
        <SidebarRevealTrigger className="text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]" />
        <Settings2 className="size-4 text-[#8c8c8c]" aria-hidden="true" />
        <span className="text-[13px] font-medium text-[#d4d4d4]">Settings</span>
      </header>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
        <div className="w-full max-w-[520px]">
          <Badge
            variant="outline"
            className="mb-4 gap-1.5 border-[#343434] bg-[#1b1b1b] text-[11px] text-[#a8a8a8]"
          >
            <Wrench className="size-3" aria-hidden="true" />
            Work in progress
          </Badge>
          <h1 className="text-2xl font-semibold tracking-tight text-[#f2f2f2]">Settings</h1>
          <p className="mt-2 max-w-[440px] text-sm leading-6 text-[#9a9a9a]">
            This page is a placeholder for now. Preferences and account options will live
            here later.
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onBackToChat}
            className="mt-6 gap-1.5"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Back to chat
          </Button>
        </div>
      </div>
    </div>
  );
}
