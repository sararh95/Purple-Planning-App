import React, { useState, useMemo } from 'react';
import { Debt, Transaction } from '../types';
import Modal from './modals/Modal';
import { formatCurrency } from '../utils';
import { paymentStatusFor, debtOccurrenceStatus } from '../utils/paymentStatus';
import { debtSchedule } from '../utils/debtSchedule';
import { AlertTriangle, Clock, Edit2, Trash2, MoreVertical, ChevronDown, TrendingUp, Zap, Check } from 'lucide-react';
import { formatDateForDisplay, formatLocalDateString, dateInMonth, monthKeyOf, parseLocalDate } from '../utils/dateUtils';
import { averageMonthlyPayment, generatePayoffPlan, assessPayoff } from '../utils/payoffUtils';

interface DebtCardProps {
    debt: Debt;
    order?: number;
    // 'hybrid' is a real strategy everywhere else (sortDebtsByStrategy, the
    // context's debtStrategy, DebtSimulator's label) — it was missing only here,
    // so every caller passing it fell through to the Avalanche label below.
    strategy: 'snowball' | 'avalanche' | 'hybrid';
    recentTransactions?: Transaction[]; // Optional history
    onMakePayment?: (debt: Debt) => void;
    onEditTransaction?: (transaction: Transaction) => void;
    onDeleteTransaction?: (id: string) => void;
    onEdit?: () => void;
    onDelete?: () => void;
    // New Interactive Props
    onTargetChange?: (debtId: string, newTarget: number) => Promise<boolean>;
    showPayoffPlan?: boolean;
    selectedMonth?: Date; // NEW context for time travel
}

const DebtCard: React.FC<DebtCardProps> = ({
    debt,
    order,
    strategy,
    recentTransactions = [],
    onMakePayment,
    onEditTransaction,
    onDeleteTransaction,
    onEdit,
    onDelete,
    onTargetChange,
    showPayoffPlan = false,
    selectedMonth = new Date() // Default to today if not provided
}) => {
    const isHighAPR = debt.rate > 20;
    const monthlyInterest = (Math.max(0, debt.balance) * (debt.rate / 100)) / 12;
    const balance = debt.balance;
    let balanceText = 'Balance unavailable';
    if (balance != null) {
        const isCredit = balance < 0;
        const magnitude = isCredit ? -balance : balance;
        const amount = debt.type === 'student_loan' ? formatCurrency(Math.abs(balance)) : `$${magnitude.toLocaleString()}`;
        balanceText = isCredit ? `${amount} credit` : amount;
    }

    // UI State
    const [showHistory, setShowHistory] = useState(false);
    const [showMenu, setShowMenu] = useState(false);
    const [isPlanExpanded, setIsPlanExpanded] = useState(false);

    // Modal State
    const [showTargetModal, setShowTargetModal] = useState(false);
    const [savingTarget, setSavingTarget] = useState(false);
    const [tempTarget, setTempTarget] = useState(debt.targetPayment || debt.minPayment);

    // Derived Values
    const isDeferred = debt.studentLoanDetails?.status === 'in_school' || debt.studentLoanDetails?.status === 'grace';
    const monthlyMinimum = debtSchedule({ ...debt, targetPayment: 0 }, monthKeyOf(selectedMonth)).reduce((sum, row) => sum + row.amount, 0);
    const currentTarget = debtSchedule(debt, monthKeyOf(selectedMonth)).reduce((sum, row) => sum + row.amount, 0);
    // BL-O368: Average monthly payment for the payoff plan so weekly/bi-weekly
    // schedules do not swing with the 0/4/5 occurrences in the selected month.
    const payoffMonthlyPayment = !isDeferred && (debt.frequency === 'weekly' || debt.frequency === 'bi-weekly') && debt.startDate
        ? Math.max(debt.targetPayment || 0, averageMonthlyPayment(debt.minPayment || 0, debt.frequency))
        : currentTarget;

    // Time Travel Logic
    // BL-O119. `isPastMonth` was computed here and never read. It is gone rather
    // than kept, because it was also WRONG: comparing month numbers only within
    // the same year makes December look 'not past' from the following January.
    // `isHistoricalView` below compares real month starts and is what the Pay
    // button actually gates on.
    // OR just generalized check (if selected is earlier than current REAL month)
    const isHistoricalView = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth(), 1) < new Date(new Date().getFullYear(), new Date().getMonth(), 1);

    // Was this month paid, and how much of it — spec A5, BL-O111/BL-O121.
    //
    // This used to be `recentTransactions.find(t => t is in the selected month)`
    // and nothing else: existence alone, over whatever list the parent happened
    // to pass, with the AMOUNT never consulted. So a $50 payment against a $200
    // target rendered "Paid $50" with a tick and removed the Pay button, and the
    // remaining $150 could not be logged from this card at all.
    //
    // The shared rule sums instead, so `partial` is a state the UI can show.
    const status = useMemo(
        () => paymentStatusFor(debt, recentTransactions, monthKeyOf(selectedMonth)),
        [debt, recentTransactions, selectedMonth]
    );

    // "Settled" — nothing more owed this month. A partial payment is NOT this,
    // which is the whole point: it keeps the Pay button reachable.
    const isPaid = status.state === 'paid' || status.state === 'overpaid';
    const isPartial = status.state === 'partial';

    // BL-O93: this was unconditionally the LAST DAY of the selected month, and
    // `debt.dueDate` — the day-of-month the user actually entered — was never
    // read on this path. A loan due on the 15th rendered "Due Aug 31" on both
    // /#/expenses and /#/debt, while the Dashboard's MonthlyObligationsCard read
    // the same field correctly and said Sep 15. Two screens, one field, two
    // answers; for a credit card that gap is a late fee.
    //
    // `dateInMonth` clamps, so a debt due on the 31st lands on the 30th in
    // September rather than rolling into October (the BL-O50/BL-O61 family).
    // Debts with no due day keep the old end-of-month fallback.
    const nextDue = debtOccurrenceStatus(debt, recentTransactions, monthKeyOf(selectedMonth)).find(row => !row.isPaid)?.date;
    const dueDate = nextDue ? parseLocalDate(nextDue) : debt.dueDate
        ? dateInMonth(selectedMonth.getFullYear(), selectedMonth.getMonth(), debt.dueDate)
        : new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 0);
    // Calculate Plan on the fly for visualization
    const payoffPlan = useMemo(() => {
        if (!showPayoffPlan) return [];
        return generatePayoffPlan(debt, payoffMonthlyPayment);
    }, [debt, payoffMonthlyPayment, showPayoffPlan]);

    const finalInstallment = payoffPlan.at(-1);
    const payoffDate = finalInstallment && finalInstallment.remainingBalance <= 0.01 ? finalInstallment.dueDate : null;

    // BL-O117. An empty `payoffPlan` means either "not showing one" or "there is
    // no finite plan at this payment". Only the second deserves to be said out
    // loud, and the old gate (`payoffPlan.length > 0`) rendered nothing for both.
    const viability = useMemo(() => assessPayoff(debt, payoffMonthlyPayment), [debt, payoffMonthlyPayment]);

    // Determines text color based on payment sufficiency
    const getTargetStatusColor = () => {
        if (currentTarget < monthlyMinimum) return 'text-red-500';
        if (currentTarget === monthlyMinimum) return 'text-[var(--color-text-muted)]';
        return 'text-emerald-500';
    };

    return (
        <>
            <div className={`p-4 rounded-xl bg-[var(--color-background-surface)] border transition-all group relative overflow-hidden ${isPaid ? 'border-emerald-500/30' : 'border-[var(--color-surface-border)] hover:border-primary/50'
                }`}>
                {/* High APR Background Decor */}
                {isHighAPR && (
                    <div className="absolute top-0 right-0 w-32 h-32 bg-red-500/5 rounded-full blur-3xl pointer-events-none -mr-10 -mt-10"></div>
                )}

                <div className="flex items-start justify-between mb-3 relative z-10">
                    <div className="flex items-center gap-3 max-md:min-w-0 max-md:[overflow-wrap:anywhere]">
                        {/* Order Badge */}
                        {!!order && debt.balance > 0 && (
                            <div className="size-8 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-sm border border-primary/20 max-md:shrink-0">
                                {order}
                            </div>
                        )}

                        {/* Debt Info */}
                        <div>
                            <h4 className="font-bold text-sm text-[var(--color-text-main)] flex items-center gap-2">
                                {debt.name}
                                {isHighAPR && (
                                    <span className="px-1.5 py-0.5 rounded bg-red-500/10 text-red-500 text-[9px] font-bold flex items-center gap-1 border border-red-500/20">
                                        <AlertTriangle size={10} /> High APR
                                    </span>
                                )}
                            </h4>
                            <p className="text-[10px] text-[var(--color-text-muted)] font-medium flex items-center gap-2">
                                <span>{debt.rate}% APR</span>
                                <span className="text-[var(--color-surface-border)]">•</span>
                                <span>${monthlyInterest.toFixed(2)}/mo interest</span>
                            </p>
                        </div>
                    </div>

                    {/* Balance & Menu */}
                    <div className="flex items-start gap-2 max-md:shrink-0">
                        <div className="text-right">
                            <div className="text-xl font-bold text-[var(--color-text-main)]">
                                {balanceText}
                            </div>
                            <div className="text-[10px] text-[var(--color-text-muted)]">
                                ${debt.minPayment}/{debt.frequency === 'weekly' ? 'week' : debt.frequency === 'bi-weekly' ? '2 weeks' : 'month'} min
                            </div>
                        </div>

                        {/* Menu */}
                        {(onEdit || onDelete || onTargetChange) && (
                            <div className="relative">
                                <button
                                    aria-label={`Debt options for ${debt.name}`}
                                    onClick={() => setShowMenu(!showMenu)}
                                    className="p-1.5 -mr-1 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-surface-hover)] transition-colors"
                                >
                                    <MoreVertical size={16} />
                                </button>

                                {showMenu && (
                                    <>
                                        <div className="fixed inset-0 z-10" onClick={() => setShowMenu(false)} />
                                        <div className="absolute right-0 top-full mt-1 w-40 py-1 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-xl z-20 overflow-hidden">
                                            {onTargetChange && (
                                                <button
                                                    onClick={() => {
                                                        setShowTargetModal(true);
                                                        setTempTarget(currentTarget);
                                                        setShowMenu(false);
                                                    }}
                                                    className="w-full px-4 py-2.5 text-left text-xs font-medium text-[var(--color-text-main)] hover:bg-[var(--color-background-light)] flex items-center gap-2 border-b border-[var(--color-surface-border)]/50"
                                                >
                                                    <TrendingUp size={14} className="text-emerald-500" /> Adjust Target
                                                </button>
                                            )}
                                            {onEdit && (
                                                <button
                                                    onClick={() => {
                                                        onEdit();
                                                        setShowMenu(false);
                                                    }}
                                                    className="w-full px-4 py-2 text-left text-xs font-medium text-[var(--color-text-main)] hover:bg-[var(--color-background-light)] flex items-center gap-2"
                                                >
                                                    <Edit2 size={12} /> Edit Details
                                                </button>
                                            )}
                                            {onDelete && (
                                                <button
                                                    onClick={() => {
                                                        onDelete();
                                                        setShowMenu(false);
                                                    }}
                                                    className="w-full px-4 py-2 text-left text-xs font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                                                >
                                                    <Trash2 size={12} /> Delete Debt
                                                </button>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* Utilization Bar (if credit limit) */}
                {debt.creditLimit && debt.creditLimit > 0 && (
                    <div className="mb-3">
                        <div className="h-1.5 w-full bg-[var(--color-surface-border)] rounded-full overflow-hidden">
                            <div
                                className={`h-full rounded-full transition-all duration-500 ${(debt.balance / debt.creditLimit) > 0.8 ? 'bg-red-500' :
                                    (debt.balance / debt.creditLimit) > 0.5 ? 'bg-orange-500' : 'bg-primary'
                                    }`}
                                style={{ width: `${Math.max(0, Math.min(((debt.balance / debt.creditLimit) * 100), 100))}%` }}
                            ></div>
                        </div>
                        <div className="flex justify-between mt-1 text-[9px] text-[var(--color-text-muted)] font-bold uppercase">
                            <span>{Math.max(0, Math.round((debt.balance / debt.creditLimit) * 100))}% Utilized</span>
                            <span>${(debt.creditLimit - debt.balance).toLocaleString()} Available</span>
                        </div>
                    </div>
                )}

                {/* Strategy Badge */}
                <div className="flex items-center justify-between mb-3">
                    <span className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">
                        {strategy === 'snowball' ? '🏔️ Snowball Priority' : strategy === 'hybrid' ? '🧗 Hybrid Priority' : '⛰️ Avalanche Priority'}
                    </span>
                </div>

                {/* NEXT PAYMENT / TARGET SECTION */}
                <div className="pt-3 border-t border-[var(--color-surface-border)]">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider flex items-center gap-1">
                            <span className="material-symbols-outlined text-[14px] text-emerald-500">event</span>
                            {isPaid ? 'Payment Status' : isPartial ? 'Partly Paid' : 'Monthly Target'}
                        </span>
                        <span className="text-[10px] text-[var(--color-text-muted)] font-medium">
                            {isDeferred
                                ? 'Deferred'
                                : `Due ${dueDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
                            }
                        </span>
                    </div>

                    <div className={`flex items-center justify-between p-3 rounded-lg border transition-colors ${isPaid
                        ? 'bg-emerald-500/10 border-emerald-500/20'
                        : isPartial
                            ? 'bg-amber-500/10 border-amber-500/20'
                            : 'bg-[var(--color-background-main)]/50 border-[var(--color-surface-border)]'
                        }`}>
                        {/* Target Amount Display (Read Only) */}
                        <div className="flex-1">
                            {isPaid ? (
                                <div>
                                    <div className="flex items-center gap-2 text-emerald-500 font-bold text-sm mb-0.5">
                                        <Check size={16} strokeWidth={3} />
                                        {status.paid === 0 && status.expected === 0 ? 'No payment due' : `Paid $${status.paid.toLocaleString()}`}
                                    </div>
                                    <p className="text-[9px] text-[var(--color-text-muted)]">
                                        {status.paidOnDate && `on ${formatDateForDisplay(status.paidOnDate, { month: 'short', day: 'numeric' })}`}
                                        {status.state === 'overpaid' && ` · $${(status.paid - status.expected).toLocaleString()} over`}
                                    </p>
                                </div>
                            ) : isPartial ? (
                                /* BL-O111. This state did not exist: a part payment
                                   rendered as fully paid and took the Pay button
                                   with it. Now it says what is left, and the button
                                   below stays reachable because `isPaid` is false. */
                                <div>
                                    <div className="flex items-baseline gap-1">
                                        <span className="text-2xl font-black text-amber-500">
                                            ${status.remaining.toLocaleString()}
                                        </span>
                                        <span className="text-[10px] text-[var(--color-text-muted)] font-medium">left</span>
                                    </div>
                                    <div className="text-[9px] text-[var(--color-text-muted)] mt-0.5">
                                        ${status.paid.toLocaleString()} of ${status.expected.toLocaleString()} paid
                                        {status.paidOnDate && ` · last on ${formatDateForDisplay(status.paidOnDate, { month: 'short', day: 'numeric' })}`}
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <div className="flex items-baseline gap-1">
                                        <span className={`text-2xl font-black ${getTargetStatusColor()}`}>
                                            {/* BL-O191: the face asks what is owed in selectedMonth.
                                                currentTarget stays the plan for forecasts and editing. */}
                                            ${status.remaining.toLocaleString()}
                                        </span>
                                        <span className="text-[10px] text-[var(--color-text-muted)] font-medium">/mo</span>
                                    </div>

                                    <div className="text-[9px] text-[var(--color-text-muted)] mt-0.5">
                                        {status.remaining > monthlyMinimum
                                            ? <span className="text-emerald-500 font-bold flex items-center gap-1"><Zap size={10} fill="currentColor" /> Includes +${(status.remaining - monthlyMinimum).toLocaleString()} extra</span>
                                            : 'Minimum payment only'
                                        }
                                    </div>
                                </>
                            )}
                        </div>

                        {/* Pay Button / Paid Status */}
                        {onMakePayment && !isDeferred && !isPaid && (
                            <button
                                onClick={() => onMakePayment(debt)}
                                className={`px-4 py-2 text-xs font-bold rounded-lg transition-all shadow-lg flex items-center gap-1 active:scale-95 ${isHistoricalView
                                    ? 'bg-gray-300 dark:bg-white/10 text-gray-500 cursor-not-allowed shadow-none'
                                    : 'bg-primary hover:bg-primary-dark text-white shadow-primary/20'
                                    }`}
                                disabled={isHistoricalView}
                                title={isHistoricalView ? "Cannot pay in past months" : "Pay now"}
                            >
                                {isHistoricalView ? 'Missed' : isPartial ? 'Pay Rest' : 'Pay Now'}
                            </button>
                        )}

                        {/* If Paid, show nice checkmark or nothing (since text is updated on left) */}
                        {isPaid && (
                            <div className="size-8 rounded-full bg-emerald-500/20 flex items-center justify-center">
                                <Check size={16} className="text-emerald-500" strokeWidth={3} />
                            </div>
                        )}
                    </div>
                </div>

                {/* BL-O117. The payment never covers the interest, so the balance
                    never falls and no plan exists. Say so, with the two numbers
                    that explain it, instead of showing an ordinary-looking card. */}
                {showPayoffPlan && !viability.viable && (
                    <div className="mt-3 pt-3 border-t border-[var(--color-surface-border)]/50">
                        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20">
                            <AlertTriangle size={14} className="text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                            <div>
                                <p className="text-[11px] font-bold text-amber-700 dark:text-amber-400">
                                    This debt never gets paid off at ${viability.payment.toLocaleString(undefined, { maximumFractionDigits: 2 })}/mo
                                </p>
                                <p className="text-[10px] text-amber-700/80 dark:text-amber-400/80 mt-0.5">
                                    {viability.monthlyInterest === 0
                                        ? 'Choose a positive monthly payment to reduce this balance.'
                                        : `This payment does not reduce the balance. Estimated monthly interest is $${viability.monthlyInterest.toFixed(2)}; pay more than that to reduce it.`}
                                </p>
                            </div>
                        </div>
                    </div>
                )}

                {/* PAYOFF PLAN VISUALIZATION (Collapsible) */}
                {showPayoffPlan && payoffPlan.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-[var(--color-surface-border)]/50">
                        <button
                            onClick={() => setIsPlanExpanded(!isPlanExpanded)}
                            className="w-full flex items-center justify-between text-[10px] font-bold text-[var(--color-text-muted)] hover:text-primary transition-colors group/btn"
                        >
                            <div className="flex items-center gap-1">
                                <TrendingUp size={12} />
                                <span>{payoffDate ? `Payoff Plan (${payoffPlan.length} months)` : `Balance remains after ${payoffPlan.length} months`}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                {payoffDate && (
                                    <span className="text-[var(--color-text-main)] group-hover/btn:text-primary">
                                        Debt Free by {formatDateForDisplay(payoffDate, { month: 'short', year: 'numeric' })}
                                    </span>
                                )}
                                {!payoffDate && finalInstallment && (
                                    <span>${finalInstallment.remainingBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} left</span>
                                )}
                                <ChevronDown size={14} className={`transition-transform duration-200 ${isPlanExpanded ? 'rotate-180' : ''}`} />
                            </div>
                        </button>

                        {isPlanExpanded && (
                            <div className="mt-3 space-y-2 max-h-48 overflow-y-auto pr-1 custom-scrollbar animate-in slide-in-from-top-2">
                                {payoffPlan.map((inst, idx) => (
                                    <div key={idx} className="flex justify-between items-center text-[10px] py-1 border-b border-[var(--color-surface-border)]/50 last:border-0">
                                        <div className="flex items-center gap-2">
                                            <div className="size-1.5 rounded-full bg-primary/50"></div>
                                            <span className="text-[var(--color-text-muted)]">
                                                {formatDateForDisplay(inst.dueDate, { month: 'short', year: 'numeric' })}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className="font-medium text-[var(--color-text-main)]">${inst.amount.toFixed(2)}</span>
                                            <span className="text-[var(--color-text-muted)] w-12 text-right">
                                                ${Math.max(0, inst.remainingBalance).toLocaleString(undefined, { maximumFractionDigits: 0 })} left
                                            </span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* Recent Activity Drawer (Mutually Exclusive or Stacked? Let's Stack) */}
                {recentTransactions && recentTransactions.length > 0 && !isPlanExpanded && (
                    <div className="mt-2 pt-2 border-t border-[var(--color-surface-border)]/50">
                        <button
                            onClick={() => setShowHistory(!showHistory)}
                            className="flex items-center gap-1 text-[10px] font-bold text-[var(--color-text-muted)] hover:text-primary transition-colors ml-auto mb-2"
                        >
                            <Clock size={12} />
                            {showHistory ? 'Hide Activity' : 'Recent Activity'}
                        </button>

                        {showHistory && (
                            <div className="space-y-1 animate-in slide-in-from-top-2 duration-200">
                                {recentTransactions.slice(0, 5).map(tx => (
                                    <div key={tx.id} className="flex items-center justify-between p-2 rounded-lg bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] hover:bg-[var(--color-background-light)] transition-colors group/tx text-[10px]">
                                        <div className="flex items-center gap-2">
                                            <div className="text-[var(--color-text-muted)] w-14">{formatDateForDisplay(tx.date, { month: 'short', day: 'numeric' })}</div>
                                            <div className="font-bold text-[var(--color-text-main)]">${tx.amount.toLocaleString()}</div>
                                        </div>

                                        <div className="flex items-center gap-1 opacity-0 group-hover/tx:opacity-100 group-focus-within/tx:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
                                            {onEditTransaction && (
                                                <button
                                                    aria-label="Edit payment"
                                                    onClick={() => onEditTransaction(tx)}
                                                    className="p-1 rounded text-[var(--color-text-muted)] hover:text-primary hover:bg-primary/10"
                                                >
                                                    <Edit2 size={12} />
                                                </button>
                                            )}
                                            {onDeleteTransaction && (
                                                <button
                                                    aria-label="Delete payment"
                                                    onClick={() => {
                                                        if (confirm('Delete this payment history?')) onDeleteTransaction(tx.id);
                                                    }}
                                                    className="p-1 rounded text-[var(--color-text-muted)] hover:text-red-500 hover:bg-red-500/10"
                                                >
                                                    <Trash2 size={12} />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* PREMIUM EDIT TARGET MODAL */}
            {showTargetModal && onTargetChange && (
                <Modal isOpen onClose={() => setShowTargetModal(false)} busy={savingTarget} title="Set Monthly Target" size="sm"><fieldset disabled={savingTarget}>
                    <div
                        className="bg-[var(--color-background-surface)] w-full max-w-sm rounded-3xl shadow-2xl overflow-hidden border border-[var(--color-surface-border)] animate-in zoom-in-95 duration-200"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="p-6 text-center">

                            <p className="text-xs text-[var(--color-text-muted)] mb-6">How much do you want to pay towards {debt.name} each month?</p>

                            <div className="relative mb-8 inline-block">
                                <span className="absolute left-0 top-1/2 -translate-y-1/2 -ml-6 text-2xl font-bold text-[var(--color-text-muted)]">$</span>
                                <input
                                    type="number"
                                    aria-label="Monthly target"
                                    min={monthlyMinimum}
                                    step="0.01"
                                    value={tempTarget}
                                    onChange={(e) => setTempTarget(Number(e.target.value))}
                                    className="text-3xl font-black text-center bg-transparent border-b-2 border-[var(--color-surface-border)] focus:border-primary outline-none w-48 text-[var(--color-text-main)] placeholder-gray-700"
                                    autoFocus
                                />
                            </div>

                            <div className="flex gap-2 justify-center mb-8">
                                <button
                                    onClick={() => setTempTarget(monthlyMinimum)}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-[10px] font-bold text-[var(--color-text-muted)] hover:bg-[var(--color-background-light)] hover:text-[var(--color-text-main)] transition-colors"
                                >
                                    Month minimum: {formatCurrency(monthlyMinimum)}
                                </button>
                                <button
                                    onClick={() => setTempTarget(prev => prev + 50)}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-[10px] font-bold text-[var(--color-text-muted)] hover:bg-[var(--color-background-light)] hover:text-emerald-500 transition-colors"
                                >
                                    + $50
                                </button>
                                <button
                                    onClick={() => setTempTarget(prev => prev + 100)}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-[10px] font-bold text-[var(--color-text-muted)] hover:bg-[var(--color-background-light)] hover:text-emerald-500 transition-colors"
                                >
                                    + $100
                                </button>
                            </div>

                            <button
                                disabled={!Number.isFinite(tempTarget) || tempTarget < monthlyMinimum || savingTarget}
                                onClick={async () => {
                                    if (savingTarget) return;
                                    setSavingTarget(true);
                                    try { if (await onTargetChange(debt.id, tempTarget)) setShowTargetModal(false); }
                                    finally { setSavingTarget(false); }
                                }}
                                className="w-full py-3 rounded-xl bg-primary hover:bg-primary-dark text-white font-bold shadow-lg shadow-primary/25 transition-all active:scale-95"
                            >
                                {savingTarget ? 'Saving…' : 'Save Target'}
                            </button>
                        </div>
                    </div>
                </fieldset></Modal>
            )}
        </>
    );
};

export default DebtCard;
