import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public override state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public override componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an unhandled error:', error, errorInfo);
  }

  public handleReset = () => {
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  public override render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex items-center justify-center p-6 font-sans">
          <div className="max-w-md w-full border border-[var(--border)] bg-[var(--surface)] rounded-[8px] p-6 space-y-4 shadow-sm text-center">
            <div className="w-10 h-10 mx-auto rounded-[6px] bg-[var(--accent)]/10 text-[var(--accent-text)] flex items-center justify-center">
              <AlertTriangle className="w-5 h-5 text-[var(--accent)]" />
            </div>
            <div className="space-y-1">
              <h2 className="font-serif text-[17px] font-bold text-[var(--fg)]">
                Something interrupted the view
              </h2>
              <p className="font-sans text-[12.5px] text-[var(--muted)] leading-relaxed">
                An unexpected component error occurred. Your work in progress in Firestore is safe.
              </p>
            </div>
            {this.state.error && (
              <pre className="text-left font-mono text-[11px] bg-[var(--bg)] border border-[var(--border)] p-3 rounded-[5px] text-[var(--muted)] overflow-x-auto max-h-32">
                {this.state.error.message || String(this.state.error)}
              </pre>
            )}
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={this.handleReset}
                className="cursor-pointer min-h-[38px] px-4 py-2 rounded-[5px] bg-[var(--fg)] text-[var(--bg)] font-sans text-[12.5px] font-medium hover:opacity-90 inline-flex items-center gap-2 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reload Application</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
