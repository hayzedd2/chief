import { memo } from 'react';
import { CopyButton } from '@/components/CopyButton';

export const UserMessage = memo(function UserMessage({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="max-w-[82%] rounded-lg border border-[#2c2c2c] bg-[#222222] px-3 py-1.5 text-[14px] leading-relaxed break-words whitespace-pre-wrap text-[#e8e8e8]">
        {text}
      </div>
      <div
        className="flex items-center gap-0.5"
        role="group"
        aria-label="Message options"
      >
        <CopyButton text={text} tooltip="Copy message" />
      </div>
    </div>
  );
});
