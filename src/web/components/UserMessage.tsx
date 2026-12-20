export function UserMessage({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[82%] rounded-lg border border-[#2c2c2c] bg-[#222222] px-3 py-1.5 text-[14px] leading-relaxed break-words whitespace-pre-wrap text-[#e8e8e8]">
        {text}
      </div>
    </div>
  );
}
