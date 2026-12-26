import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  MAX_SESSION_TITLE_LENGTH,
  normalizeSessionTitle,
} from '@/lib/sessionTitles';
import { cn } from '@/lib/utils';

interface SessionTitleInputProps {
  initialTitle: string;
  onSave: (title: string) => Promise<boolean>;
  onCancel: () => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Inline session title editor shared by the header and sidebar. It focuses
 * and selects the existing title on mount, saves on Enter/blur, and cancels
 * on Escape without losing the draft when the server rejects the rename.
 */
export function SessionTitleInput({
  initialTitle,
  onSave,
  onCancel,
  ariaLabel = 'Rename chat',
  className,
}: SessionTitleInputProps) {
  const [value, setValue] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const closedRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const commit = async (fromBlur: boolean): Promise<void> => {
    if (savingRef.current || closedRef.current) return;
    const next = normalizeSessionTitle(value);
    if (!next) {
      if (fromBlur) {
        closedRef.current = true;
        onCancel();
        return;
      }
      setFailed(true);
      inputRef.current?.focus();
      return;
    }
    if (next === normalizeSessionTitle(initialTitle)) {
      closedRef.current = true;
      onCancel();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setFailed(false);
    const saved = await onSave(next);
    savingRef.current = false;
    if (saved) {
      closedRef.current = true;
      setSaving(false);
      return;
    }
    setSaving(false);
    setFailed(true);
    if (!fromBlur) inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return;
      event.preventDefault();
      void commit(false);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closedRef.current = true;
      onCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      readOnly={saving}
      maxLength={MAX_SESSION_TITLE_LENGTH}
      aria-label={ariaLabel}
      aria-invalid={failed || undefined}
      aria-busy={saving || undefined}
      title={failed ? 'Could not rename chat.' : undefined}
      spellCheck={false}
      onChange={(event) => {
        setValue(event.target.value);
        setFailed(false);
      }}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        void commit(true);
      }}
      className={cn(
        'min-w-0 border bg-[#1e1e1e] text-[#f2f2f2] outline-none transition-colors',
        failed
          ? 'border-[#a34a4a] focus:border-[#c05a5a]'
          : 'border-[#4a4a4a] focus:border-[#707070]',
        className,
      )}
    />
  );
}
