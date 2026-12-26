import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

interface SessionMenuItemsProps {
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  className?: string;
  onRename?: () => void;
  onRegenerateTitle?: () => void;
  onExport?: () => void;
  exportDisabled?: boolean;
  onDelete?: () => void;
}

/**
 * Shared session actions menu used by the header and sidebar.
 */
export function SessionMenuItems({
  align = 'start',
  sideOffset = 6,
  className,
  onRename,
  onRegenerateTitle,
  onExport,
  exportDisabled = false,
  onDelete,
}: SessionMenuItemsProps) {
  return (
    <DropdownMenuContent align={align} sideOffset={sideOffset} className={cn('w-48', className)}>
      <DropdownMenuItem
        onSelect={onRename}
        className="px-2.5 py-1.5 text-[13px] text-[#d4d4d4]"
      >
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={onRegenerateTitle}
        className="px-2.5 py-1.5 text-[13px] text-[#d4d4d4]"
      >
        Regenerate title
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={onExport}
        disabled={exportDisabled}
        title={exportDisabled ? 'Stop the current run to export this chat.' : undefined}
        className="px-2.5 py-1.5 text-[13px] text-[#d4d4d4]"
      >
        Export...
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        onSelect={onDelete}
        className="px-2.5 py-1.5 text-[13px]"
      >
        Delete...
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
