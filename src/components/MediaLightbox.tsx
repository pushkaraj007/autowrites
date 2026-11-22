import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { safeImageSrc, sanitizeSvgHtml } from '../utils/safeUrl.ts';

export type LightboxMedia =
  | {
      type: 'image';
      src: string;
      alt: string;
      caption?: string;
    }
  | {
      type: 'svg';
      svgHtml: string;
      title?: string;
    };

interface MediaLightboxProps {
  media: LightboxMedia | null;
  onClose: () => void;
}

export function MediaLightbox({ media, onClose }: MediaLightboxProps) {
  const prefersReducedMotion = useReducedMotion();
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    setZoomed(false);
  }, [media]);

  useEffect(() => {
    if (!media) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [media, onClose]);

  if (typeof document === 'undefined') return null;

  const titleText =
    media?.type === 'image'
      ? media.caption || (media.alt !== 'Illustration or diagram' ? media.alt : 'Image')
      : media?.title || 'Architecture Diagram';

  return createPortal(
    <AnimatePresence>
      {media && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={titleText}
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex flex-col bg-black/80 backdrop-blur-sm p-3 sm:p-6"
        >
          {/* Top toolbar */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center justify-between gap-3 max-w-6xl w-full mx-auto pb-3 shrink-0 text-white"
          >
            <p className="font-sans text-[13px] sm:text-[14px] text-white/85 truncate">
              {titleText}
            </p>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="cursor-pointer min-h-[38px] px-3 rounded-md border border-white/20 bg-white/10 hover:bg-white/20 font-mono text-[12px] text-white transition-colors"
              >
                {zoomed ? 'Fit screen' : 'Zoom 150%'}
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close preview"
                className="cursor-pointer min-h-[38px] min-w-[38px] rounded-md border border-white/20 bg-white/10 hover:bg-white/20 font-sans text-[15px] text-white flex items-center justify-center transition-colors"
              >
                ✕
              </button>
            </div>
          </div>

          {/* Media stage */}
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className={`flex-1 max-w-6xl w-full mx-auto rounded-lg border border-white/15 bg-[var(--surface)] overflow-auto flex ${
              zoomed ? 'items-start justify-start p-4 sm:p-6' : 'items-center justify-center p-3 sm:p-6'
            }`}
          >
            {media.type === 'image' ? (
              <img
                src={safeImageSrc(media.src)}
                alt={media.alt}
                onClick={() => setZoomed((z) => !z)}
                className={
                  zoomed
                    ? 'cursor-zoom-out max-w-none w-[150%] sm:w-[135%] h-auto mx-auto'
                    : 'cursor-zoom-in max-w-full max-h-[calc(100vh-140px)] object-contain mx-auto'
                }
                referrerPolicy="no-referrer"
              />
            ) : (
              <div
                onClick={() => setZoomed((z) => !z)}
                className={
                  zoomed
                    ? 'cursor-zoom-out min-w-[900px] sm:min-w-[1200px] w-[145%] [&>svg]:w-full [&>svg]:h-auto mx-auto'
                    : 'cursor-zoom-in w-full max-h-[calc(100vh-140px)] flex items-center justify-center [&>svg]:max-w-full [&>svg]:max-h-[calc(100vh-150px)] [&>svg]:w-auto [&>svg]:h-auto'
                }
                dangerouslySetInnerHTML={{ __html: sanitizeSvgHtml(media.svgHtml) }}
              />
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
