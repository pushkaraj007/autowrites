import { useState } from 'react';
import { Check, Link2 } from 'lucide-react';
import { useToast } from './Toast.tsx';

interface ShareButtonProps {
  title: string;
  url?: string;
}

export function ShareButton({ title, url }: ShareButtonProps) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopyLink = async () => {
    const targetUrl =
      url || (typeof window !== 'undefined' ? window.location.href : '');
    if (!targetUrl) return;

    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopied(true);
      toast('Link copied.', 'success');
      window.setTimeout(() => setCopied(false), 1800);
      return;
    } catch {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({ title, url: targetUrl });
          return;
        } catch {
          // User cancelled native share
        }
      }
      toast('Could not copy link.', 'error');
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopyLink}
      title={copied ? 'Link copied' : 'Copy link'}
      aria-label={copied ? 'Link copied' : 'Copy link'}
      className={`cursor-pointer inline-flex items-center justify-center w-8 h-8 rounded-md border transition-colors shrink-0 ${
        copied
          ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--surface)]'
          : 'border-[var(--border)] text-[var(--muted)] bg-[var(--surface)] hover:text-[var(--fg)] hover:border-[var(--border-strong)]'
      }`}
    >
      {copied ? (
        <Check className="w-3.5 h-3.5" aria-hidden="true" />
      ) : (
        <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
      )}
    </button>
  );
}
