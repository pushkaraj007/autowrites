import { Code2, Database, Upload } from 'lucide-react';

interface EmptyWorkspaceStateProps {
  stepTitle: string;
  stepDescription: string;
  loadingSample?: boolean;
  onUploadClick: () => void;
  onPasteSqlClick: () => void;
  onLoadSample: () => void;
}

export function EmptyWorkspaceState({
  stepTitle,
  stepDescription,
  loadingSample = false,
  onUploadClick,
  onPasteSqlClick,
  onLoadSample,
}: EmptyWorkspaceStateProps) {
  return (
    <div className="max-w-xl mx-auto my-8 sm:my-14 border border-[var(--border)] bg-[var(--surface)] rounded-xl p-6 sm:p-8 text-center space-y-5">
      <div className="space-y-2">
        <h2 className="font-serif text-[22px] sm:text-[26px] font-medium text-[var(--fg)] leading-tight">
          {stepTitle}
        </h2>
        <p className="text-[14px] text-[var(--muted)] leading-relaxed">
          {stepDescription}
        </p>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={onUploadClick}
          className="cursor-pointer min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13.5px] font-medium hover:brightness-105 inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Upload className="w-4 h-4" />
          <span>Upload CSV / Excel / DB</span>
        </button>

        <button
          type="button"
          onClick={onPasteSqlClick}
          className="cursor-pointer min-h-[44px] px-4 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[13.5px] font-medium hover:border-[var(--accent)] inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Code2 className="w-4 h-4 text-[var(--muted)]" />
          <span>Paste SQL Schema</span>
        </button>
      </div>

      <div className="pt-3 border-t border-[var(--border)]">
        <button
          type="button"
          onClick={onLoadSample}
          disabled={loadingSample}
          className="cursor-pointer inline-flex items-center justify-center gap-2 min-h-[40px] px-3 text-[13px] text-[var(--muted)] hover:text-[var(--fg)] underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--accent)] disabled:opacity-50"
        >
          <Database className="w-3.5 h-3.5" />
          <span>
            {loadingSample
              ? 'Loading sample database…'
              : 'Or load the 7-table Sample Fund Database to try it out'}
          </span>
        </button>
      </div>
    </div>
  );
}
