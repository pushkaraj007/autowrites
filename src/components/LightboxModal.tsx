import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { safeImageSrc, sanitizeSvgHtml } from '../utils/safeUrl.ts';

export interface LightboxPayload {
  type: 'image' | 'svg';
  src?: string;
  svgHtml?: string;
  alt?: string;
  caption?: string;
}

interface LightboxModalProps {
  item: LightboxPayload | null;
  onClose: () => void;
}

export function LightboxModal({ item, onClose }: LightboxModalProps) {
  const prefersReducedMotion = useReducedMotion();
  const [zoom, setZoom] = useState<number>(1);

  useEffect(() => {
    setZoom(1);
  }, [item]);

  useEffect(() => {
    if (!item) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))));
      } else if (e.key === '-') {
        setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))));
      } else if (e.key === '0') {
        setZoom(1);
      }
    };

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [item, onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {item && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={item.alt || item.caption || 'Expanded view'}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.01 : 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-[100] flex flex-col bg-black/82 backdrop-blur-sm p-3 sm:p-6 select-none"
        >
          {/* Top Bar Controls */}
          <div
            className="flex items-center justify-between gap-4 pb-3 shrink-0 text-white/90"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="font-sans text-[13px] sm:text-[14px] text-white/80 truncate max-w-[60vw]">
              {item.caption || item.alt || (item.type === 'svg' ? 'Architecture Diagram' : 'Image Preview')}
            </p>

            <div className="flex items-center gap-1.5 sm:gap-2 font-mono text-[12px]">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
                aria-label="Zoom out"
                className="cursor-pointer px-2.5 py-1.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 transition-colors"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="Reset zoom"
                className="cursor-pointer px-2.5 py-1.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 transition-colors min-w-[54px] text-center"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                aria-label="Zoom in"
                className="cursor-pointer px-2.5 py-1.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 transition-colors"
              >
                +
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close popup"
                className="cursor-pointer ml-1 sm:ml-2 px-3 py-1.5 rounded border border-white/25 bg-white/15 hover:bg-white/25 text-white font-sans font-medium transition-colors"
              >
                ✕ Close
              </button>
            </div>
          </div>

          {/* Scrollable Zoom Canvas */}
          <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center">
            <motion.div
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: 'center center',
                borderRadius: '8px',
              }}
              className="transition-transform duration-150 ease-out bg-[var(--surface)] border border-[var(--border)] shadow-2xl p-3 sm:p-5 max-w-[92vw] max-h-[82vh] flex items-center justify-center"
            >
              {item.type === 'svg' && item.svgHtml ? (
                <div
                  className="max-w-[88vw] max-h-[76vh] overflow-auto [&>svg]:max-w-full [&>svg]:h-auto [&>svg]:min-w-[300px] sm:[&>svg]:min-w-[560px]"
                  dangerouslySetInnerHTML={{ __html: sanitizeSvgHtml(item.svgHtml) }}
                />
              ) : (
                <img
                  src={safeImageSrc(item.src)}
                  alt={item.alt || 'Expanded view'}
                  className="max-w-[88vw] max-h-[76vh] object-contain mx-auto"
                  referrerPolicy="no-referrer"
                />
              )}
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
