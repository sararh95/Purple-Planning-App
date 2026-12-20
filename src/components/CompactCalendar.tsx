import React, { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CalendarEvent } from '../hooks/useCalendarEvents';

const isPaidDebtDue = (event: CalendarEvent) => event.isDebtDue && event.isPaid;

const DailySummaryCard: React.FC<{
    transactions: CalendarEvent[];
    date: Date;
    formatMoney: (amount: number) => string;
    expanded?: boolean;
}> = ({ transactions, date, formatMoney, expanded = false }) => {

    // Determine displayed transactions based on expansion state
    const displayTransactions = expanded ? transactions : transactions.slice(0, 5);
    const hasMore = transactions.length > displayTransactions.length;
    const dailyNet = transactions.reduce((sum, event) => {
        if (isPaidDebtDue(event)) return sum;
        return sum + (event.type === 'income' ? event.amount : -event.amount);
    }, 0);

    return (
        <div className={`bg-[var(--color-background-surface)]/95 backdrop-blur-md border border-[var(--color-surface-border)] rounded-2xl shadow-2xl p-4 transition-all animate-in fade-in zoom-in-95 slide-in-from-bottom-2 duration-200 ${expanded ? '' : ''}`}>
            {!expanded && (
                <div className="flex items-center justify-between mb-3 border-b border-[var(--color-surface-border)] pb-2">
                    <div className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                        {date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}
                    </div>
                </div>
            )}
            <div className={`space-y-2 ${expanded ? '' : 'max-h-40 overflow-y-auto custom-scrollbar'}`}>
                {displayTransactions.map((t) => (
                    <div key={t.id} className={`flex justify-between items-center gap-2 ${t.isPaid ? 'opacity-70' : ''} p-1 hover:bg-[var(--color-background-light)] rounded-lg transition-colors`}>
                        <div className="flex items-center gap-2 overflow-hidden flex-1">
                            <div className={`size-1.5 rounded-full shrink-0 ${t.type === 'income' ? 'bg-[#059669] dark:bg-[#0bda73]' : t.eventType === 'bnpl' ? 'bg-pink-500' : t.eventType === 'projected' ? 'bg-teal-500' : t.isRecurring ? 'bg-purple-500' : 'bg-orange-500'}`}></div>
                            <div className="flex flex-col min-w-0">
                                <span className="text-xs font-medium text-[var(--color-text-main)] truncate">
                                    {t.description}
                                </span>
                                {t.isPaid && (
                                    <div className="flex items-center gap-1">
                                        <span className="text-[8px] font-bold text-emerald-500 uppercase">Paid</span>
                                        {t.paidOnDate && (
                                            <span className="text-[8px] text-[var(--color-text-muted)] whitespace-nowrap">
                                                on {new Date(t.paidOnDate + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                        {!isPaidDebtDue(t) && (
                            <span className={`text-xs font-bold shrink-0 ${t.type === 'income' ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--color-text-main)]'}`}>
                                {t.type === 'income' ? '+' : '-'}${t.amount.toLocaleString()}
                            </span>
                        )}
                    </div>
                ))}
                {hasMore && (
                    <div className="text-[10px] text-[var(--color-text-muted)] text-center pt-2">
                        +{transactions.length - 5} more
                    </div>
                )}
                {transactions.length === 0 && (
                    <div className="text-[10px] text-[var(--color-text-muted)] text-center py-2">
                        No transactions recorded
                    </div>
                )}
            </div>
            {!expanded && (
                <div className="mt-3 pt-3 border-t border-[var(--color-surface-border)] flex justify-between items-center">
                    <span className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase">Daily Net</span>
                    <span className={`text-xs font-bold ${dailyNet >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                        {formatMoney(dailyNet)}
                    </span>
                </div>
            )}
        </div>
    );
};

interface CompactCalendarProps {
    eventsByDay: Map<number, CalendarEvent[]>;
    currentDate: Date; selectedDate: Date | null;
    onDateSelect?: (date: Date) => void;
    onMonthChange?: (date: Date) => void;
}

const CompactCalendar: React.FC<CompactCalendarProps> = React.memo(({ eventsByDay, currentDate, selectedDate, onDateSelect, onMonthChange }) => {

    const currentMonth = currentDate.getMonth();
    const currentYear = currentDate.getFullYear();
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    const firstDayOfMonth = new Date(currentYear, currentMonth, 1).getDay();

    const handleMonthChange = (delta: number) => {
        const newMonth = new Date(currentYear, currentMonth + delta, 1);
        onMonthChange?.(newMonth); // Notify parent of month change
    };

    const handleDayClick = (day: number) => {
        const clickedDate = new Date(currentYear, currentMonth, day);
        onDateSelect?.(clickedDate);
    };

    // Memoized calendar cells
    const allCalendarCells = useMemo(() => {
        const emptyDays = Array.from({ length: firstDayOfMonth }, (_, i) => null);
        const monthDays = Array.from({ length: daysInMonth }, (_, i) => i + 1);
        return [...emptyDays, ...monthDays];
    }, [firstDayOfMonth, daysInMonth]);

    const formatMoney = (amount: number) => {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);
    };

    const selectedDayTransactions = selectedDate ? (eventsByDay.get(selectedDate.getDate()) || []) : [];

    return (
        <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col transition-all duration-300">
            {/* Header */}
            <div className="flex justify-between items-center mb-4">
                <h3 className="font-bold text-base text-[var(--color-text-main)]">Financial Calendar</h3>
                <div className="flex items-center bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-lg px-2 py-1">
                    <button onClick={() => handleMonthChange(-1)} className="p-1 hover:text-primary transition-colors">
                        <ChevronLeft size={16} className="text-[var(--color-text-muted)]" />
                    </button>
                    <span className="px-2 text-xs font-bold text-[var(--color-text-main)] min-w-[100px] text-center">
                        {currentDate.toLocaleString('default', { month: 'short', year: 'numeric' })}
                    </span>
                    <button onClick={() => handleMonthChange(1)} className="p-1 hover:text-primary transition-colors">
                        <ChevronRight size={16} className="text-[var(--color-text-muted)]" />
                    </button>
                </div>
            </div>

            {/* Selection Info */}
            {selectedDate && (
                <div className="mb-3 p-2 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-between animate-in fade-in slide-in-from-top-1">
                    <span className="text-xs font-bold text-primary">
                        Selected: {selectedDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                    <button
                        onClick={() => {
                            onMonthChange?.(new Date(currentYear, currentMonth, 1));
                        }}
                        className="text-xs font-bold text-primary hover:text-primary-dark"
                    >
                        Clear
                    </button>
                </div>
            )}

            {/* Legend */}
            <div className="flex gap-3 text-[9px] font-bold mb-3 flex-wrap">
                <span className="flex items-center gap-1 text-[var(--color-text-muted)]">
                    <div className="size-1.5 rounded-full bg-emerald-500/50"></div> Paid
                </span>
                <span className="flex items-center gap-1 text-[var(--color-text-muted)]">
                    <div className="size-1.5 rounded-full bg-purple-500"></div> Upcoming
                </span>
                <span className="flex items-center gap-1 text-[var(--color-text-muted)]">
                    <div className="size-1.5 rounded-full bg-pink-500"></div> BNPL
                </span>
                <span className="flex items-center gap-1 text-[var(--color-text-muted)]">
                    <div className="size-1.5 rounded-full bg-teal-500"></div> Planned
                </span>
                <span className="flex items-center gap-1 text-[var(--color-text-muted)]">
                    <div className="size-1.5 rounded-full bg-[#059669]"></div> Income
                </span>
            </div>

            {/* Calendar Grid */}
            <div className="flex-1 flex flex-col select-none">
                <div className="grid grid-cols-7 mb-1 text-center">
                    {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, idx) => (
                        <div key={`day-${idx}`} className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase">{d}</div>
                    ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                    {allCalendarCells.map((day, i) => {
                        if (day === null) {
                            return <div key={`empty-${i}`} className="bg-transparent" />;
                        }

                        const dayTransactions = eventsByDay.get(day) || [];
                        const hasBill = dayTransactions.some(t => t.isRecurring && t.type === 'expense' &&
                            t.eventType !== 'bnpl' && t.eventType !== 'projected' && t.eventType !== 'subscription' && t.eventType !== 'debt-payment');
                        const hasBNPL = dayTransactions.some(t => t.eventType === 'bnpl');
                        const hasProjected = dayTransactions.some(t => t.eventType === 'projected');
                        const hasSubscription = dayTransactions.some(t => t.eventType === 'subscription');
                        const hasBudget = dayTransactions.some(t => t.eventType === 'budget');
                        const hasIncome = dayTransactions.some(t => t.type === 'income');
                        const hasExpense = dayTransactions.some(t => t.type === 'expense' && !t.isRecurring && t.eventType !== 'projected' && t.eventType !== 'subscription');
                        const hasDebtPayment = dayTransactions.some(t => t.eventType === 'debt-payment');

                        const hasPayment = hasBill || hasBNPL || hasProjected || hasSubscription || hasBudget;

                        // Check if ALL payments for this day are paid
                        const payments = dayTransactions.filter(t => t.eventType === 'bill' || t.eventType === 'bnpl' || t.eventType === 'projected' || t.eventType === 'subscription' || t.eventType === 'budget');
                        const allPaid = payments.length > 0 && payments.every(t => t.isPaid);
                        const somePaid = payments.length > 0 && payments.some(t => t.isPaid);

                        const now = new Date();
                        const isToday = day === now.getDate() && currentMonth === now.getMonth() && currentYear === now.getFullYear();
                        const isSelected = selectedDate?.getDate() === day &&
                            selectedDate?.getMonth() === currentMonth &&
                            selectedDate?.getFullYear() === currentYear;

                        // determine border/bg class
                        let cellClass = 'border-[var(--color-surface-border)]/50 bg-[var(--color-background-light)]/50 hover:bg-[var(--color-background-light)] hover:border-primary/30';

                        if (isSelected) {
                            cellClass = 'border-primary ring-2 ring-primary bg-primary/10';
                        } else if (isToday) {
                            cellClass = 'border-primary ring-1 ring-primary bg-primary/5';
                        } else if (allPaid && hasPayment) {
                            // ALL PAID STATE - GREEN
                            cellClass = 'border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 hover:border-emerald-500/60 shadow-sm shadow-emerald-500/10';
                        } else if (hasPayment) {
                            // PENDING/UNPAID STATE - PURPLE
                            cellClass = 'border-purple-500/50 bg-purple-500/15 hover:bg-purple-500/25 hover:border-purple-500/60 dark:bg-purple-500/25 shadow-sm shadow-purple-500/10';
                        }

                        return (
                            <div
                                key={i}
                                onClick={() => handleDayClick(day)}
                                className={`group relative h-10 rounded-lg border p-1 flex flex-col justify-between transition-all cursor-pointer ${cellClass}`}
                            >
                                {/* Day Number */}
                                <div className="flex justify-between items-start">
                                    <span className={`text-[10px] font-medium ${isSelected || isToday ? 'text-primary font-bold' : allPaid && hasPayment ? 'text-emerald-600 dark:text-emerald-400 font-bold' : hasPayment ? 'text-purple-600 dark:text-purple-400 font-bold' : 'text-[var(--color-text-muted)]'}`}>
                                        {day}
                                    </span>
                                    {isToday && !isSelected && <div className="size-1 rounded-full bg-primary mt-0.5"></div>}
                                </div>

                                {/* Dots */}
                                <div className="flex gap-0.5 justify-end">
                                    {hasPayment && (
                                        <div className={`h-0.5 w-2 rounded-full ${allPaid ? 'bg-emerald-500' :
                                            hasBNPL ? 'bg-pink-500' :
                                                hasProjected ? 'bg-teal-500' :
                                                    hasSubscription ? 'bg-purple-500' : 'bg-purple-500'
                                            }`}></div>
                                    )}
                                    {hasIncome && <div className="size-1 rounded-full bg-[#059669] dark:bg-[#0bda73]"></div>}
                                    {(hasDebtPayment || (hasExpense && !allPaid)) && <div className="size-1 rounded-full bg-orange-500"></div>}
                                </div>

                                {/* Tooltip - HIDDEN ON MOBILE/TOUCH via generic CSS detection (md:block) */}
                                {dayTransactions.length > 0 && (
                                    <div className="hidden md:block opacity-0 group-hover:opacity-100 absolute z-[100] bottom-full right-0 mb-3 w-64 pointer-events-none">
                                        <DailySummaryCard transactions={dayTransactions} date={new Date(currentYear, currentMonth, day)} formatMoney={formatMoney} />
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Mobile/Selected Detail View - ALWAYS VISIBLE when selected */}
            {selectedDate && selectedDayTransactions.length > 0 && (
                <div className="mt-4 pt-4 border-t border-[var(--color-surface-border)] animate-in fade-in slide-in-from-top-2">
                    <h4 className="text-xs font-bold text-[var(--color-text-muted)] mb-2">
                        Selected Day Details — {selectedDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                    </h4>
                    <DailySummaryCard transactions={selectedDayTransactions} date={selectedDate} formatMoney={formatMoney} expanded={true} />
                </div>
            )}
        </div>
    );
}, (prevProps, nextProps) => {
    return prevProps.eventsByDay === nextProps.eventsByDay &&
        prevProps.currentDate.getTime() === nextProps.currentDate.getTime() &&
        prevProps.onDateSelect === nextProps.onDateSelect &&
        prevProps.onMonthChange === nextProps.onMonthChange;
});

CompactCalendar.displayName = 'CompactCalendar';

export default CompactCalendar;
