import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';

export const EDITORIAL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface FadeUpProps {
  children: ReactNode;
  delay?: number;
  y?: number;
  duration?: number;
  className?: string;
}

export function FadeUp({
  children,
  delay = 0,
  y = 10,
  duration = 0.36,
  className,
}: FadeUpProps) {
  const prefersReducedMotion = useReducedMotion();

  if (prefersReducedMotion) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration, delay, ease: EDITORIAL_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function ExpandDivider({
  delay = 0.08,
  className = '',
}: {
  delay?: number;
  className?: string;
}) {
  const prefersReducedMotion = useReducedMotion();

  if (prefersReducedMotion) {
    return <div className={`h-px w-full bg-[var(--border)] ${className}`} />;
  }

  return (
    <motion.div
      initial={{ opacity: 0, scaleX: 0.72 }}
      animate={{ opacity: 1, scaleX: 1 }}
      transition={{ duration: 0.34, delay, ease: EDITORIAL_EASE }}
      style={{ transformOrigin: 'left center' }}
      className={`h-px w-full bg-[var(--border)] ${className}`}
    />
  );
}

export function StaggerGrid({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={className}>{children}</div>;
}

export function StaggerTile({
  children,
  index = 0,
  delay,
  className = '',
}: {
  children: ReactNode;
  index?: number;
  delay?: number;
  className?: string;
}) {
  const prefersReducedMotion = useReducedMotion();

  if (prefersReducedMotion) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.34,
        delay: delay ?? Math.min(index * 0.04, 0.24),
        ease: EDITORIAL_EASE,
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function TileGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
      {Array.from({ length: count }, (_, idx) => (
        <div
          key={idx}
          className="p-4 sm:p-5 rounded-lg bg-[var(--surface)] border border-[var(--border)] flex flex-col justify-between gap-3.5 min-h-[118px] sm:min-h-[126px]"
        >
          <div className="space-y-2.5">
            <div className="h-3 w-28 skeleton-shimmer rounded" />
            <div className="h-5 w-11/12 skeleton-shimmer rounded" />
            <div className="h-4 w-3/4 skeleton-shimmer rounded" />
          </div>
          <div className="flex items-center justify-between pt-1">
            <div className="h-3 w-32 skeleton-shimmer rounded" />
            <div className="h-3 w-8 skeleton-shimmer rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ArticleSkeleton() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_260px] gap-10 lg:gap-14 items-start pb-12 page-fade">
      <div className="min-w-0 max-w-[840px] w-full space-y-6">
        <div className="flex items-center justify-between">
          <div className="h-4 w-28 skeleton-shimmer rounded" />
          <div className="h-8 w-8 skeleton-shimmer rounded-md" />
        </div>
        <div className="space-y-3">
          <div className="h-3.5 w-36 skeleton-shimmer rounded" />
          <div className="h-10 w-11/12 skeleton-shimmer rounded-md" />
          <div className="h-10 w-3/4 skeleton-shimmer rounded-md" />
          <div className="h-4 w-5/6 skeleton-shimmer rounded mt-2" />
          <div className="h-4 w-2/3 skeleton-shimmer rounded" />
        </div>
        <div className="h-px w-full bg-[var(--border)]" />
        <div className="space-y-3.5 pt-2">
          <div className="h-4 w-full skeleton-shimmer rounded" />
          <div className="h-4 w-11/12 skeleton-shimmer rounded" />
          <div className="h-4 w-5/6 skeleton-shimmer rounded" />
          <div className="h-40 w-full skeleton-shimmer rounded-lg my-4" />
          <div className="h-4 w-full skeleton-shimmer rounded" />
          <div className="h-4 w-10/12 skeleton-shimmer rounded" />
          <div className="h-4 w-4/5 skeleton-shimmer rounded" />
        </div>
      </div>

      <div className="hidden lg:block border-l border-[var(--border)] pl-6 space-y-4">
        <div className="h-3 w-20 skeleton-shimmer rounded" />
        <div className="h-4 w-36 skeleton-shimmer rounded" />
        <div className="h-1 w-full skeleton-shimmer rounded-full" />
        <div className="pt-4 border-t border-[var(--border)] space-y-2.5">
          <div className="h-3 w-24 skeleton-shimmer rounded" />
          <div className="h-4 w-44 skeleton-shimmer rounded" />
          <div className="h-4 w-36 skeleton-shimmer rounded" />
          <div className="h-4 w-40 skeleton-shimmer rounded" />
        </div>
      </div>
    </div>
  );
}
