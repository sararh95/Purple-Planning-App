import React from 'react';

/**
 * Loading placeholders that mirror the shape of the content they stand in for.
 *
 * A centred spinner tells the user "something is happening" but nothing about
 * what, and the layout jumps when real content replaces it. A skeleton keeps
 * the page structure stable and makes the wait feel shorter because the shape
 * is already familiar.
 *
 * The pulse honours prefers-reduced-motion (see index.css).
 */

export interface SkeletonProps {
    className?: string;
    /** Rounded pill, for text lines. */
    rounded?: boolean;
}

export const Skeleton: React.FC<SkeletonProps> = ({ className = '', rounded = true }) => (
    <div
        aria-hidden="true"
        className={`animate-skeleton-pulse bg-[var(--color-surface-border)]/60 dark:bg-white/10 ${rounded ? 'rounded-lg' : ''} ${className}`}
    />
);

/** A block of text lines, last one short so it reads as a paragraph. */
export const SkeletonText: React.FC<{ lines?: number; className?: string }> = ({
    lines = 3,
    className = ''
}) => (
    <div className={`space-y-2 ${className}`}>
        {Array.from({ length: lines }).map((_, i) => (
            <Skeleton
                key={i}
                className={`h-3 ${i === lines - 1 ? 'w-2/3' : 'w-full'}`}
            />
        ))}
    </div>
);

/** Card-shaped placeholder, matching the app's rounded surface style. */
export const SkeletonCard: React.FC<{ className?: string }> = ({ className = '' }) => (
    <div
        className={`p-5 rounded-2xl border border-[var(--color-surface-border)] bg-[var(--color-background-surface)] ${className}`}
    >
        <div className="flex items-center gap-3 mb-4">
            <Skeleton className="size-10 rounded-xl" />
            <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-1/3" />
                <Skeleton className="h-2.5 w-1/2" />
            </div>
        </div>
        <Skeleton className="h-2 w-full mb-2" />
        <div className="flex justify-between">
            <Skeleton className="h-2.5 w-16" />
            <Skeleton className="h-2.5 w-16" />
        </div>
    </div>
);

/**
 * Full-page placeholder used while a route's data loads. Announced politely so
 * screen-reader users hear that something is loading rather than silence.
 */
export const SkeletonPage: React.FC<{ cards?: number }> = ({ cards = 3 }) => (
    <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="p-6 space-y-6 animate-modal-backdrop"
    >
        <span className="sr-only">Loading…</span>

        {/* Page heading */}
        <div className="space-y-3">
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-3 w-72" />
        </div>

        {/* Stat row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
                <div
                    key={i}
                    className="p-4 rounded-2xl border border-[var(--color-surface-border)] bg-[var(--color-background-surface)] space-y-3"
                >
                    <Skeleton className="h-2.5 w-20" />
                    <Skeleton className="h-6 w-24" />
                </div>
            ))}
        </div>

        {/* Content cards */}
        <div className="grid gap-4 lg:grid-cols-2">
            {Array.from({ length: cards }).map((_, i) => (
                <SkeletonCard key={i} />
            ))}
        </div>
    </div>
);

export default Skeleton;
