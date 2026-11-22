import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export interface ToastMessage {
  id: string;
  text: string;
  type: 'success' | 'error' | 'info';
}

interface ToastContextType {
  toast: (text: string, type?: 'success' | 'error' | 'info') => void;
}

const ToastContext = createContext<ToastContextType>({
  toast: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const toast = (text: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => {
      const deduped = prev.filter((item) => item.text !== text);
      return [...deduped.slice(-2), { id, text, type }];
    });
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <aside
        aria-live="polite"
        aria-label="Notifications"
        className="fixed bottom-5 right-5 z-[60] flex flex-col gap-2 max-w-[420px] w-[calc(100vw-40px)] pointer-events-none"
      >
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} onDismiss={() => removeToast(t.id)} />
        ))}
      </aside>
    </ToastContext.Provider>
  );
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: () => void;
}) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, 3200);
    return () => window.clearTimeout(timer);
  }, [onDismiss]);

  const dotColor =
    toast.type === 'error'
      ? 'bg-rose-500'
      : toast.type === 'success'
        ? 'bg-emerald-500'
        : 'bg-[var(--accent)]';

  return (
    <div
      role="status"
      className="pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 min-h-[44px] bg-[var(--surface)] text-[var(--fg)] border border-[var(--border)] shadow-md text-[13.5px] font-sans"
      style={{ borderRadius: '4px' }}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className={`w-2 h-2 shrink-0 rounded-full ${dotColor}`} />
        <span className="truncate">{toast.text}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] min-w-[32px] min-h-[32px] flex items-center justify-center font-mono text-[14px]"
      >
        ✕
      </button>
    </div>
  );
}
