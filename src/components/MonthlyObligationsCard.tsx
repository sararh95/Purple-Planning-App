import React, { useState } from 'react';
import { parseLocalDate, ordinalDay } from '../utils/dateUtils';
import { CheckCircle2, CircleDollarSign, Clock, X, ChevronRight, Receipt, PiggyBank } from 'lucide-react';
import { ObligationItem } from '../hooks/useCalendarEvents';
// Removed useFinance as we are no longer paying from here

interface MonthlyObligationsCardProps {
    stats: {
        totalExpected: number;
        totalPaid: number;
        remaining: number;
        breakdown: ObligationItem[];
    };
    currentDate: Date;
}

const MonthlyObligationsCard: React.FC<MonthlyObligationsCardProps> = ({ stats, currentDate }) => {
    const { totalExpected, totalPaid, remaining, breakdown } = stats;
    const [isModalOpen, setIsModalOpen] = useState(false);

    // Calculate progress percentage
    // Avoid division by zero
    const progress = totalExpected > 0 ? (totalPaid / totalExpected) * 100 : 0;

    // Determine status color based on progress
    let statusColor = "text-purple-500";
    let progressColor = "bg-purple-500";
    if (progress >= 100) {
        statusColor = "text-emerald-500";
        progressColor = "bg-emerald-500";
    } else if (progress > 75) {
        statusColor = "text-teal-500";
        progressColor = "bg-teal-500";
    }

    const monthName = currentDate.toLocaleString('default', { month: 'long' });

    const getIcon = (type: string) => {
        switch (type) {
            case 'budget': return <PiggyBank size={14} />;
            case 'bill': return <Receipt size={14} />;
            case 'subscription': return <Receipt size={14} />;
            default: return <CircleDollarSign size={14} />;
        }
    };

    return (
        <>
            <div
                onClick={() => setIsModalOpen(true)}
                className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] h-full flex flex-col justify-between relative overflow-hidden group cursor-pointer hover:border-primary/30 transition-colors"
            >
                {/* Background Decoration */}
                <div className={`absolute top-0 right-0 p-24 ${progressColor}/5 blur-3xl rounded-full pointer-events-none transition-colors duration-500`}></div>

                <div>
                    <div className="flex justify-between items-start mb-4 relative z-10">
                        <div>
                            <h3 className="font-bold text-base text-[var(--color-text-main)] flex items-center gap-2">
                                Monthly Obligations
                                <ChevronRight size={14} className="opacity-0 group-hover:opacity-50 transition-opacity" />
                            </h3>
                            <p className="text-xs text-[var(--color-text-muted)] font-medium">For {monthName}</p>
                        </div>
                        <div className={`p-2 rounded-full ${progressColor}/10 ${statusColor}`}>
                            <CircleDollarSign size={20} />
                        </div>
                    </div>

                    {/* Main Stats */}
                    <div className="space-y-4 relative z-10">
                        <div className="flex justify-between items-end">
                            <div>
                                <p className="text-[10px] uppercase font-bold text-[var(--color-text-muted)] tracking-wider mb-1">Total Expected</p>
                                <p className="text-2xl font-black text-[var(--color-text-main)]">
                                    ${totalExpected.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                </p>
                            </div>
                            <div className="text-right">
                                <p className="text-[10px] uppercase font-bold text-[var(--color-text-muted)] tracking-wider mb-1">Paid</p>
                                <p className={`text-xl font-bold ${statusColor}`}>
                                    ${totalPaid.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                </p>
                            </div>
                        </div>

                        {/* Progress Bar */}
                        <div className="h-3 w-full bg-[var(--color-surface-border)]/50 rounded-full overflow-hidden">
                            <div
                                className={`h-full ${progressColor} transition-all duration-1000 ease-out relative`}
                                style={{ width: `${Math.min(100, progress)}%` }}
                            >
                                {/* Shimmer effect */}
                                <div className="absolute inset-0 bg-white/20 skew-x-12 -translate-x-full animate-[shimmer_2s_infinite]"></div>
                            </div>
                        </div>

                        <div className="flex justify-between items-center text-xs pt-1">
                            <div className="flex items-center gap-1.5 text-[var(--color-text-muted)] font-medium">
                                <Clock size={14} />
                                <span>{Math.round(progress)}% Complete</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="text-[var(--color-text-muted)] font-medium">Remaining:</span>
                                <span className="font-bold text-[var(--color-text-main)]">${remaining.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Completion Badge (Only if 100%) */}
                {progress >= 100 && (
                    <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-emerald-500 opacity-10 rotate-12 pointer-events-none">
                        <CheckCircle2 size={120} />
                    </div>
                )}
            </div>

            {/* Detailed Breakdown Modal */}
            {isModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
                    <div className="bg-[var(--color-background-surface)] rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col border border-[var(--color-surface-border)] shadow-2xl animate-in zoom-in-95 duration-200">

                        {/* Header */}
                        <div className="p-4 border-b border-[var(--color-surface-border)] flex justify-between items-center shrink-0">
                            <div>
                                <h3 className="font-bold text-lg text-[var(--color-text-main)]">Obligations Breakdown</h3>
                                <p className="text-xs text-[var(--color-text-muted)]">Includes all monthly bills, subscriptions, and budgets. A bill inside a budget counts once.</p>
                            </div>
                            <button
                                onClick={(e) => { e.stopPropagation(); setIsModalOpen(false); }}
                                className="p-2 hover:bg-[var(--color-background-light)] rounded-full transition-colors text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        {/* List */}
                        <div className="overflow-y-auto p-4 space-y-6 flex-1">
                            {breakdown.length === 0 ? (
                                <div className="text-center py-8 text-[var(--color-text-muted)]">
                                    No obligations found for this month.
                                </div>
                            ) : (
                                <>
                                    {/* Remaining Items */}
                                    {breakdown.some(item => !item.isPaid) && (
                                        <div>
                                            <h4 className="text-xs font-bold uppercase text-[var(--color-text-muted)] tracking-wider mb-2 px-1">Remaining Items</h4>
                                            <div className="space-y-2">
                                                {breakdown.filter(item => !item.isPaid).map((item, idx) => (
                                                    <div
                                                        key={`unpaid-${item.id}-${idx}`}
                                                        className="flex items-center justify-between p-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)]/50"
                                                    >
                                                        <div className="flex items-center gap-3">
                                                            <div className={`p-2 rounded-lg ${item.type === 'budget' ? 'bg-blue-500/10 text-blue-500' : 'bg-purple-500/10 text-purple-500'}`}>
                                                                {getIcon(item.type)}
                                                            </div>
                                                            <div>
                                                                <p className="font-bold text-sm text-[var(--color-text-main)]">
                                                                    {item.name}
                                                                </p>
                                                                <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
                                                                    <span className="capitalize">{item.type}</span>
                                                                    {item.dueDate && <span>• Due {ordinalDay(parseLocalDate(item.dueDate).getDate())}</span>}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div className="text-right">
                                                            <p className="font-bold text-sm text-[var(--color-text-main)]">
                                                                ${item.amount.toLocaleString()}
                                                            </p>
                                                            <p className="text-xs font-medium text-[var(--color-text-muted)]">
                                                                {item.paidAmount > 0 ? `Paid: $${item.paidAmount.toLocaleString()}` : 'Unpaid'}
                                                            </p>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {/* Paid Items */}
                                    {breakdown.some(item => item.isPaid) && (
                                        <div>
                                            <h4 className="text-xs font-bold uppercase text-[var(--color-text-muted)] tracking-wider mb-2 px-1 mt-2">Paid</h4>
                                            <div className="space-y-2">
                                                {breakdown.filter(item => item.isPaid).map((item, idx) => (
                                                    <div
                                                        key={`paid-${item.id}-${idx}`}
                                                        className="flex items-center justify-between p-3 rounded-xl bg-[var(--color-background-light)]/40 border border-[var(--color-surface-border)]/30 opacity-60 grayscale-[0.5]"
                                                    >
                                                        <div className="flex items-center gap-3">
                                                            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-500">
                                                                <CheckCircle2 size={14} />
                                                            </div>
                                                            <div>
                                                                <p className="font-bold text-sm text-[var(--color-text-main)]">
                                                                    {item.name}
                                                                </p>
                                                                <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
                                                                    <span className="capitalize">{item.type}</span>
                                                                    <span className="text-emerald-500 font-bold">• Completed</span>
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div className="text-right">
                                                            <p className="font-bold text-sm text-[var(--color-text-main)]">
                                                                ${item.amount.toLocaleString()}
                                                            </p>
                                                            <div className="flex items-center justify-end gap-1 text-xs font-bold text-emerald-500">
                                                                Paid
                                                            </div>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {/* Footer Summary */}
                        <div className="p-4 bg-[var(--color-background-light)] border-t border-[var(--color-surface-border)] rounded-b-2xl shrink-0 flex justify-between items-center text-sm">
                            <span className="font-medium text-[var(--color-text-muted)]">Total Remaining</span>
                            <span className="font-bold text-[var(--color-text-main)] text-lg">${remaining.toLocaleString()}</span>
                        </div>
                    </div>
                    {/* Backdrop click to close */}
                    <div className="absolute inset-0 -z-10" onClick={() => setIsModalOpen(false)} />
                </div>
            )}
        </>
    );
};

export default MonthlyObligationsCard;
