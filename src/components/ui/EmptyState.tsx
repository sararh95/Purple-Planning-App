import React from 'react';

/**
 * What a page shows when it has nothing to show.
 *
 * An empty list with no explanation reads as broken — the user cannot tell
 * whether their data failed to load or they simply have not added anything
 * yet. Each empty state names the situation and offers the single action that
 * resolves it.
 */

export interface EmptyStateProps {
    /** Material Symbols ligature, e.g. "savings". */
    icon?: string;
    title: string;
    /** One sentence: why this is empty and what to do about it. */
    description?: string;
    action?: {
        label: string;
        onClick: () => void;
    };
    /** Secondary, lower-emphasis action. */
    secondaryAction?: {
        label: string;
        onClick: () => void;
    };
    className?: string;
    /** Tighter padding, for empty states inside a card rather than a page. */
    compact?: boolean;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
    icon = 'inbox',
    title,
    description,
    action,
    secondaryAction,
    className = '',
    compact = false
}) => (
    <div
        className={`flex flex-col items-center justify-center text-center ${compact ? 'py-8 px-4' : 'py-16 px-6'} ${className}`}
    >
        <div
            aria-hidden="true"
            className={`${compact ? 'size-12' : 'size-16'} rounded-2xl bg-[var(--color-surface-border)]/50 dark:bg-white/5 flex items-center justify-center text-[var(--color-text-muted)] mb-4`}
        >
            <span className={`material-symbols-outlined ${compact ? 'text-[24px]' : 'text-[32px]'}`}>
                {icon}
            </span>
        </div>

        <h3 className={`font-bold text-[var(--color-text-main)] ${compact ? 'text-sm' : 'text-base'}`}>
            {title}
        </h3>

        {description && (
            <p className="mt-1.5 max-w-sm text-sm text-[var(--color-text-muted)] leading-relaxed">
                {description}
            </p>
        )}

        {(action || secondaryAction) && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                {action && (
                    <button
                        type="button"
                        onClick={action.onClick}
                        className="px-5 py-2.5 rounded-xl bg-primary hover:bg-primary-dark text-white text-sm font-bold shadow-lg shadow-primary/25 transition-all"
                    >
                        {action.label}
                    </button>
                )}
                {secondaryAction && (
                    <button
                        type="button"
                        onClick={secondaryAction.onClick}
                        className="px-5 py-2.5 rounded-xl text-sm font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                    >
                        {secondaryAction.label}
                    </button>
                )}
            </div>
        )}
    </div>
);

export default EmptyState;
