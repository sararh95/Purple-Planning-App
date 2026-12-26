import React from 'react';
import { SinkingFund } from '../types';
import { formatCurrency } from '../utils/currency';
import { format, isValid } from 'date-fns';
import { parseLocalDate } from '../utils/dateUtils';
import GoalPlanSummary from './GoalPlanSummary';
import { goalProgressFill } from '../utils/goalProgress';

interface SinkingFundCardProps {
    fund: SinkingFund;
    onContribute: (id: string, amount: number) => void;
    onEdit: (fund: SinkingFund) => void;
}

const SinkingFundCard: React.FC<SinkingFundCardProps> = ({ fund, onContribute, onEdit }) => {
    // Calculations
    const progress = fund.targetAmount > 0 ? Math.min((fund.savedAmount / fund.targetAmount) * 100, 100) : 0;
    const remaining = fund.targetAmount - fund.savedAmount;

    // Status Logic
    const targetDate = fund.targetDate ? parseLocalDate(fund.targetDate) : new Date(NaN);

    // Color Theme (Default to indigo if missing)
    const colorClass = fund.color || 'bg-indigo-500';
    const textColorClass = colorClass.replace('bg-', 'text-');
    const progressFill = goalProgressFill(fund.color);

    return (
        <div className="group relative bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl p-5 hover:border-[var(--color-text-description)] transition-all shadow-sm hover:shadow-md">

            {/* Header */}
            <div className="flex justify-between items-start mb-4">
                <div className="flex items-center gap-3 min-w-0">
                    <div className={`p-3 rounded-xl ${colorClass}/10 ${textColorClass} flex items-center justify-center`}>
                        <span className="material-symbols-outlined">{fund.icon || 'savings'}</span>
                    </div>
                    <div className="min-w-0">
                        <h3 className="font-bold text-[var(--color-text-main)] truncate max-w-[150px]">{fund.name}</h3>
                        <div className="text-xs text-[var(--color-text-muted)] flex items-center gap-1">
                            <span className="material-symbols-outlined text-[12px]">event</span>
                            {isValid(targetDate) ? format(targetDate, 'MMM yyyy') : 'No Date'}
                        </div>
                    </div>
                </div>

                <button
                    aria-label={`Edit ${fund.name}`}
                    onClick={() => onEdit(fund)}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 p-2 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-surface-hover)] rounded-lg transition-all"
                >
                    <span className="material-symbols-outlined text-[18px]">edit</span>
                </button>
            </div>

            {/* Progress Bar */}
            <div className="mb-4">
                <div className="flex flex-wrap gap-2 justify-between text-xs font-semibold mb-1.5">
                    <span className="text-[var(--color-text-muted)]">{Math.round(progress)}% Saved</span>
                    <span className="text-[var(--color-text-main)]"><span className="whitespace-nowrap">{formatCurrency(fund.savedAmount)}</span> / <span className="whitespace-nowrap">{formatCurrency(fund.targetAmount)}</span></span>
                </div>
                <div className="h-2.5 w-full bg-[var(--color-background-light)] rounded-full overflow-hidden">
                    <div
                        className={['h-full', progressFill.className, 'transition-all duration-500 ease-out'].filter(Boolean).join(' ')}
                        style={{ width: `${progress}%`, ...(progressFill.backgroundColor ? { backgroundColor: progressFill.backgroundColor } : {}) }}
                    />
                </div>
            </div>

            {/* Footer / Action */}
            <div className="flex flex-wrap gap-3 items-center justify-between pt-2 border-t border-[var(--color-surface-border)]">
                <div className="text-xs">
                    <GoalPlanSummary goal={{ ...fund, deadline: fund.targetDate }} />
                </div>

                {remaining > 0 && (
                    <button
                        onClick={() => onContribute(fund.id, 0)} // Opens modal with 0 or pre-set? We'll assume open modal.
                        className="px-3 py-1.5 bg-[var(--color-background-main)] hover:bg-[var(--color-surface-hover)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                    >
                        <span className="material-symbols-outlined text-[16px]">add</span>
                        Contribute
                    </button>
                )}
            </div>
        </div>
    );
};

export default SinkingFundCard;
