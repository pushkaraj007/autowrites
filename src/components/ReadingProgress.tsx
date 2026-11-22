import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

interface ReadingProgressProps {
  embedded?: boolean;
  active?: boolean;
}

export function ReadingProgress({ embedded = false, active = true }: ReadingProgressProps) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;

    if (!active) {
      el.style.opacity = '0';
      el.style.transform = 'scaleX(0)';
      return;
    }

    let rafId = 0;

    const update = () => {
      rafId = 0;
      const node = barRef.current;
      if (!node) return;
      const doc = document.documentElement;
      const scrollable = doc.scrollHeight - window.innerHeight;
      if (scrollable <= 20) {
        node.style.opacity = '0';
        node.style.transform = 'scaleX(0)';
        return;
      }
      const scrollTop = window.scrollY || doc.scrollTop || 0;
      const pct = Math.min(1, Math.max(0, scrollTop / scrollable));
      node.style.opacity = pct > 0.002 ? '1' : '0';
      node.style.transform = `scaleX(${pct})`;
    };

    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => scheduleUpdate())
        : null;
    if (resizeObserver && document.body) {
      resizeObserver.observe(document.body);
    }

    return () => {
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      if (resizeObserver) resizeObserver.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [pathname, active]);

  return (
    <div
      ref={barRef}
      aria-hidden="true"
      className={
        embedded
          ? 'absolute left-0 right-0 -bottom-px h-[2.5px] pointer-events-none origin-left bg-[var(--accent)] will-change-transform'
          : 'fixed top-0 left-0 right-0 h-[2.5px] z-50 pointer-events-none origin-left bg-[var(--accent)] will-change-transform'
      }
      style={{
        opacity: 0,
        transform: 'scaleX(0)',
        transition: 'opacity 180ms ease-out',
      }}
    />
  );
}
