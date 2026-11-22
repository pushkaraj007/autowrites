import { Info, X } from 'lucide-react';

interface TabExplainerBannerProps {
  message: string;
  dismissed: boolean;
  onDismiss: () => void;
}

export function TabExplainerBanner({
  message,
  dismissed,
  onDismiss,
}: TabExplainerBannerProps) {
  if (dismissed) return null;

  return (
    <div className="mb-5 px-3.5 py-2.5 border border-[var(--border)] bg-[var(--surface)] rounded-md flex items-center justify-between gap-3 text-[13px] text-[var(--muted)]">
      <div className="flex items-center gap-2.5 min-w-0">
        <Info className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
        <span className="leading-snug">{message}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss tip"
        className="cursor-pointer p-1 rounded text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)] shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
