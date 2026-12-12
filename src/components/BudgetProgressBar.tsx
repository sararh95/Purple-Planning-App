import React from 'react';
import { formatBudgetCurrency as formatCurrency } from '../utils/currency';

interface BudgetProgressBarProps {
    category: string;
    spent: number;
    limit: number;
    color?: string; // Optional override
}

const BudgetProgressBar: React.FC<BudgetProgressBarProps> = ({ category, spent, limit, color }) => {
    const ratio = limit > 0 ? spent / limit : (spent > 0 ? 1 : 0);
    const percent = Math.min(100, Math.max(0, ratio * 100)); // Clamp 0-100 for bar width
    const rawPercent = ratio * 100;
    // Status follows displayed cents, so floating point dust cannot be an overspend.
    const isOver = Math.round(spent * 100) > Math.round(limit * 100);
    const remaining = limit - spent;

    // Determine Status & Colors
    let statusText = 'On Track';
    let statusColor = 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20';
    let barGradient = 'from-blue-500 to-indigo-500'; // Default Light Mode Gradient
    let progressColor = 'text-blue-600 dark:text-blue-400';

    if (isOver) {
        statusText = 'Over Budget';
        statusColor = 'text-red-500 bg-red-500/10 border-red-500/20';
        barGradient = 'from-red-500 to-orange-500';
        progressColor = 'text-red-500';
    } else if (rawPercent > 85) {
        statusText = 'Near Limit';
        statusColor = 'text-amber-500 bg-amber-500/10 border-amber-500/20';
        barGradient = 'from-amber-400 to-orange-500';
        progressColor = 'text-amber-600 dark:text-amber-400';
    } else {
        // Safe / Good state
        // Use user's primary color palette for "On Track" if desired, or distinct colors
        // The mockups showed Purple/Pink for Dark Mode.
        barGradient = 'from-[var(--color-primary)] to-[var(--color-accent-pink)]';
        progressColor = 'text-[var(--color-primary)]';
    }

    return (
        <div className="w-full">
            {/* Header: Spent vs Limit Text */}
            <div className="flex flex-wrap gap-2 justify-between items-end mb-2">
                <div className="flex flex-wrap items-baseline gap-1 min-w-0">
                    <span className={`whitespace-nowrap text-sm font-bold ${isOver ? 'text-red-500' : 'text-[var(--color-text-main)]'}`}>
                        {formatCurrency(spent)}
                    </span>
                    <span className="whitespace-nowrap text-xs text-[var(--color-text-muted)]">
                        of {formatCurrency(limit)}
                    </span>
                </div>

                {/* Status Badge */}
                <div className={`max-w-full px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${statusColor}`}>
                    <span className="material-symbols-outlined text-[12px] filled">
                        {isOver ? 'warning' : rawPercent > 85 ? 'priority_high' : 'check_circle'}
                    </span>
                    {statusText}
                </div>
            </div>

            {/* Progress Bar Container */}
            <div className="relative h-4 w-full bg-[var(--color-surface-border)]/30 rounded-full overflow-hidden shadow-inner">
                {/* Shimmer/Glow Background Effect */}
                <div className="absolute inset-0 bg-white/5 dark:bg-black/10"></div>

                {/* Active Progress Bar */}
                <div
                    className={`absolute top-0 left-0 h-full rounded-full bg-gradient-to-r ${barGradient} transition-all duration-1000 ease-out shadow-[0_0_10px_rgba(124,58,237,0.3)] relative overflow-hidden`}
                    style={{ width: `${percent}%` }}
                >
                    {/* Inner Shimmer Animation */}
                    <div className="absolute top-0 left-0 w-full h-full bg-gradient-to-r from-transparent via-white/20 to-transparent -translate-x-full animate-shimmer"></div>
                </div>
            </div>

            {/* Footer: Percentage & Remaining */}
            <div className="flex flex-wrap gap-x-2 justify-between items-center mt-1.5">
                <span className={`text-xs font-bold ${progressColor}`}>
                    {Math.round(rawPercent)}%
                </span>
                <span className={`text-xs font-medium ${isOver ? 'text-red-500' : 'text-[var(--color-text-muted)]'}`}>
                    {isOver ? `${formatCurrency(Math.abs(remaining))} over` : `${formatCurrency(remaining)} left`}
                </span>
            </div>
        </div>
    );
};

export default BudgetProgressBar;
