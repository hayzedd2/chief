import { CopyButton } from '@/components/CopyButton';
import { Markdown } from '@/components/Markdown';

export function AssistantMessage({ text }: { text: string }) {
  return (
    <div className="group/message relative">
      <div className="pr-7">
        <Markdown>{text}</Markdown>
      </div>
      <div className="absolute top-0 right-0 opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
        <CopyButton text={text} tooltip="Copy message" />
      </div>
    </div>
  );
}
