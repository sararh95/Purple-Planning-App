import React, { useState, useEffect, useRef } from 'react';
import { Debt, BNPLPlan } from '../types';
import { useFinance } from '../context/FinanceContext';
import { formatDateForDisplay, getTodayLocalDateString } from '../utils/dateUtils';
import { installmentState, summarisePlan, summariseProvider } from '../utils/bnplStatus';
import { ChevronDown, ChevronUp, ShoppingBag, Calendar, CheckCircle, MoreVertical, Trash2, Edit2, RotateCcw, CalendarClock } from 'lucide-react';
import toast from 'react-hot-toast';
import { isLiabilityAccount } from '../utils/netWorth';
import { formatCurrency } from '../utils';
import { splitPlanRefund, refundFingerprint, paymentIdsFor, type RefundDestination, type RefundPaymentRow, type UnrecordedReason } from '../utils/bnplRefund';

interface BNPLProviderCardProps {
    debt: Debt;
    onAddPlan?: () => void;
    onEdit?: () => void;
    /** Gets the provider's plan documents, so the host can say what a delete takes (D1). */
    onDelete?: (plans: BNPLPlan[]) => void;
    onEditPlan?: (plan: BNPLPlan) => void;
    /** Gets the plan too, so the host can name it in its question (D1). */
    onDeletePlan?: (planId: string, plan: BNPLPlan) => void;
    showPayButton?: boolean;
}

const BNPLProviderCard: React.FC<BNPLProviderCardProps> = ({ debt, onAddPlan, onEdit, onDelete, onEditPlan, onDeletePlan, showPayButton = true }) => {
    const { payBNPLInstallment, refundBNPLPlan, rescheduleBNPLInstallment, transactions, updateTransaction, deleteTransaction, subscribeToBNPLPlans, accounts, debts, bnplRefundReady } = useFinance();
    const [subCollectionPlans, setSubCollectionPlans] = useState<BNPLPlan[]>([]);
    const [subCollectionPlansReady, setSubCollectionPlansReady] = useState(false);
    const [subCollectionPlansFailed, setSubCollectionPlansFailed] = useState(false);
    const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);
    const [showMenu, setShowMenu] = useState(false);
    const [openPlanMenuId, setOpenPlanMenuId] = useState<string | null>(null);
    const [showHistory, setShowHistory] = useState(false);
    const [undoingRefund, setUndoingRefund] = useState<string | null>(null);

    // Payment Modal State
    const [showPaymentModal, setShowPaymentModal] = useState(false);
    const [pendingPayment, setPendingPayment] = useState<{ providerId: string; planId: string; installmentId: string; amount: number; merchant: string } | null>(null);
    const [paymentDate, setPaymentDate] = useState(getTodayLocalDateString());
    const [paymentAccountId, setPaymentAccountId] = useState('');
    const paymentAccounts = accounts.filter(account => !isLiabilityAccount(account));
    const hasPaymentAccount = paymentAccounts.some(account => account.id === paymentAccountId);
    const [isPaying, setIsPaying] = useState(false);

    // Refund Modal State (spec C4)
    const [showRefundModal, setShowRefundModal] = useState(false);
    const [refundSelection, setRefundSelection] = useState<{ planId: string; merchant: string } | null>(null);
    const [refundDate, setRefundDate] = useState(getTodayLocalDateString());
    const [isRefunding, setIsRefunding] = useState(false);
    // B6: where paid money with no recorded source goes. '' is Sara's default,
    // "No money came back"; otherwise `account:<id>` or `card:<id>`.
    const [refundUnrecordedTo, setRefundUnrecordedTo] = useState('');
    const [refundPickName, setRefundPickName] = useState('');
    // B6 review: the name of a pick that was deleted while the dialog was open.
    const [refundPickGone, setRefundPickGone] = useState<string | null>(null);
    const refundAccounts = accounts.filter(account => !isLiabilityAccount(account));
    const refundCards = debts.filter(row => row.type === 'credit_card');
    const pickOptions = [
        ...refundAccounts.map(account => ({ value: `account:${account.id}`, name: account.name })),
        ...refundCards.map(card => ({ value: `card:${card.id}`, name: card.name }))
    ];
    // A pick counts only while it is still one of the options. If it goes (a
    // delete in another tab), the split ignores it rather than crash the screen.
    const pickStillThere = !refundUnrecordedTo || pickOptions.some(option => option.value === refundUnrecordedTo);
    const unrecordedTo: RefundDestination | null = refundUnrecordedTo && pickStillThere
        ? { kind: refundUnrecordedTo.startsWith('card:') ? 'card' : 'account', id: refundUnrecordedTo.slice(refundUnrecordedTo.indexOf(':') + 1) }
        : null;
    useEffect(() => {
        if (!refundUnrecordedTo || pickStillThere) return;
        setRefundPickGone(refundPickName || 'The place you picked');
        setRefundUnrecordedTo('');
    }, [refundUnrecordedTo, pickStillThere, refundPickName]);
    const destinationName = (destination: RefundDestination) => destination.kind === 'account'
        ? accounts.find(account => account.id === destination.id)?.name ?? 'a deleted account'
        : debts.find(row => row.id === destination.id)?.name ?? 'a deleted card';
    const unrecordedReason: Record<UnrecordedReason, string> = {
        'no-payment-row': 'marked paid, with no payment record',
        'no-source': 'its payment has no Paid From',
        'two-sources': 'its payment names both an account and a card',
        'source-gone': 'the account or card it came from was deleted'
    };
    // Reschedule Modal State (spec C5)
    const [showRescheduleModal, setShowRescheduleModal] = useState(false);
    const [pendingReschedule, setPendingReschedule] = useState<{ planId: string; installmentId: string; merchant: string; amount: number; dueDate: string } | null>(null);
    const [rescheduleDate, setRescheduleDate] = useState('');
    const [isRescheduling, setIsRescheduling] = useState(false);

    // Edit Payment Modal State
    const [showEditModal, setShowEditModal] = useState(false);
    const [editingPayment, setEditingPayment] = useState<{ transactionId: string; amount: number; date: string; merchant: string; installmentId: string } | null>(null);
    const [editAmount, setEditAmount] = useState('');
    const [editDate, setEditDate] = useState('');
    const [isEditingPayment, setIsEditingPayment] = useState(false);
    const [openInstallmentMenuId, setOpenInstallmentMenuId] = useState<string | null>(null);

    // One "today" for the whole card, so every row agrees on what is late even
    // if the component re-renders across midnight.
    const todayStr = getTodayLocalDateString();

    // Stats
    const totalUtilization = debt.balance;
    const limit = debt.creditLimit || 0;
    const utilizationPercent = limit > 0 ? (totalUtilization / limit) * 100 : 0;
    // Subscribe to Sub-collection Plans
    useEffect(() => {
        const unsubscribe = subscribeToBNPLPlans(debt.id, (plans, ready, failed) => {
            if (plans !== null && !failed) setSubCollectionPlans(plans);
            setSubCollectionPlansReady(ready);
            setSubCollectionPlansFailed(!!failed);
        });
        return () => unsubscribe();
    }, [debt.id, subscribeToBNPLPlans]);

    // Determine which plans to show (V2 vs Legacy)
    // Preference: Sub-collection > Legacy
    const hasLegacyPlans = debt.bnplPlans && debt.bnplPlans.length > 0;
    const hasV2Plans = subCollectionPlans.length > 0;

    // If we have V2 plans, show them. Otherwise fallback to legacy.
    const displayPlans = hasV2Plans ? subCollectionPlans : (debt.bnplPlans || []);
    const activePlans = displayPlans.filter(p => p.status === 'active');
    const historicalPlans = displayPlans.filter(p => p.status !== 'active');

    // Keep only identity in state: both plan statuses and payment sources can
    // arrive after Refund opens, including the first server read after reload.
    const refundPlan = displayPlans.find(plan => plan.id === refundSelection?.planId);
    const refundInstallments = refundPlan?.installments ?? [];
    const refundPayments: Record<string, RefundPaymentRow[]> = {};
    let refundPaymentsReady = true;
    for (const installment of refundInstallments.filter(row => row.status === 'paid')) {
        const ids = paymentIdsFor(installment, debt.id, refundPlan!.id, transactions);
        const rows = ids.map(id => transactions.find(row => row.id === id));
        if (rows.some(row => !row)) refundPaymentsReady = false;
        refundPayments[installment.id] = rows.filter((row): row is NonNullable<typeof row> => !!row);
    }
    const pending = refundInstallments.filter(row => row.status === 'pending');
    const pendingRefund = refundSelection && {
        ...refundSelection, merchant: refundPlan?.merchant ?? refundSelection.merchant,
        cancelCount: pending.length,
        cancelAmount: Math.round(pending.reduce((sum, row) => sum + (row.amount || 0), 0) * 100) / 100
    };
    const refundReadsReady = bnplRefundReady && subCollectionPlansReady && !subCollectionPlansFailed;
    const refundReady = !!refundPlan && refundReadsReady && refundPaymentsReady;
    // The transaction still computes its own split and checks what was shown.
    const refundSplit = pendingRefund ? splitPlanRefund(refundInstallments, refundPayments, {
        unrecordedTo,
        sourceExists: destination => destination.kind === 'account'
            ? accounts.some(account => account.id === destination.id)
            : debts.some(row => row.id === destination.id)
    }) : null;
    useEffect(() => {
        if (refundPlan?.status !== 'refunded' || !subCollectionPlansReady) return;
        setShowRefundModal(false);
        setRefundSelection(null);
    }, [refundPlan?.status, subCollectionPlansReady]);

    // Arrears across every active plan this provider holds.
    const providerSummary = summariseProvider(activePlans, todayStr);

    // DEBUG: Log the provider data
    if (import.meta.env.DEV) {
        console.log(`[BNPLProviderCard] Provider: ${debt.name}`);
        console.log(`[BNPLProviderCard] Legacy Plans:`, debt.bnplPlans?.length);
        console.log(`[BNPLProviderCard] V2 Plans:`, subCollectionPlans.length);
        console.log(`[BNPLProviderCard] Displaying:`, activePlans.length);
    }

    const togglePlan = (id: string) => {
        setExpandedPlanId(expandedPlanId === id ? null : id);
    };

    const handlePayInstallment = async (providerId: string, planId: string, installmentId: string, amount: number, merchant: string) => {
        // Open modal instead of immediate payment
        setPendingPayment({ providerId, planId, installmentId, amount, merchant });
        setPaymentDate(getTodayLocalDateString());
        setPaymentAccountId('');
        setShowPaymentModal(true);
    };

    const confirmPayment = async () => {
        if (!pendingPayment || isPaying || !hasPaymentAccount) return;
        setIsPaying(true);
        try {
            const result = await payBNPLInstallment(pendingPayment.providerId, pendingPayment.planId, pendingPayment.installmentId, paymentDate, paymentAccountId);
            if (!result.ok) return;
            setShowPaymentModal(false);
            setPendingPayment(null);
        } catch (err: any) {
            console.error(err);
            // If it's a Zod error (which usually comes wrapped or as a specific type), try to show details
            // But usually err.message is enough if it differs from default
            const errorMessage = err?.message || 'Failed to record payment';
            toast.error(`Error: ${errorMessage}`);
        } finally { setIsPaying(false); }
    };

    /**
     * Refund a plan — spec `C4`.
     *
     * Confirmed rather than immediate, and the modal spells out all three
     * consequences, because two of them are not obvious from the word "refund":
     * money comes BACK as income, and the plan leaves this card (it is filtered
     * to `status === 'active'`, exactly as a completed plan is). A user who
     * expected a reversible toggle should find that out before clicking, not
     * after.
     *
     * B6 (`BL-O145`): each payment goes back to the account or card it came
     * from, and the modal names each one with its amount. Paid money with no
     * recorded source is listed, and comes back only if Sara picks a place.
     */
    const handleRefundPlan = (plan: BNPLPlan) => {
        setRefundSelection({ planId: plan.id, merchant: plan.merchant });
        setRefundDate(getTodayLocalDateString());
        setRefundUnrecordedTo('');
        setRefundPickName('');
        setRefundPickGone(null);
        setShowRefundModal(true);
        setOpenPlanMenuId(null);
    };

    const confirmRefund = async () => {
        if (!pendingRefund || isRefunding || !refundReady) return;
        // Keep the dialog stable while the atomic refund command settles.
        setIsRefunding(true);
        try {
            // refundBNPLPlan reports its own outcome, success or failure.
            const result = await refundBNPLPlan(debt.id, pendingRefund.planId, refundDate,
                { unrecordedTo, expected: refundSplit ? refundFingerprint(refundSplit) : undefined });
            if (!result.ok) return;
            setShowRefundModal(false);
            setRefundSelection(null);
        } finally {
            setIsRefunding(false);
        }
    };

    /** Spec C5: move one date, leave everything else alone. */
    const handleReschedule = (planId: string, inst: { id: string; amount: number; dueDate: string }, merchant: string) => {
        setPendingReschedule({ planId, installmentId: inst.id, merchant, amount: inst.amount, dueDate: inst.dueDate });
        setRescheduleDate(inst.dueDate);
        setShowRescheduleModal(true);
        setOpenInstallmentMenuId(null);
    };

    const confirmReschedule = async () => {
        if (!pendingReschedule || isRescheduling) return;
        setIsRescheduling(true);
        try {
            const result = await rescheduleBNPLInstallment(debt.id, pendingReschedule.planId, pendingReschedule.installmentId, rescheduleDate);
            if (!result.ok) return;
            setShowRescheduleModal(false);
            setPendingReschedule(null);
        } finally {
            setIsRescheduling(false);
        }
    };

    // Close menus when clicking outside
    useEffect(() => {
        const handleClickOutside = () => {
            setShowMenu(false);
            setOpenPlanMenuId(null);
            setOpenInstallmentMenuId(null);
        };
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    // Handle editing a paid installment
    const handleEditPaidInstallment = (installmentId: string, merchant: string) => {
        // Find the transaction linked to this installment
        const linkedTx = transactions.find(t => t.linkedInstallmentId === installmentId);
        if (linkedTx) {
            setEditingPayment({
                transactionId: linkedTx.id,
                amount: linkedTx.amount,
                date: linkedTx.date,
                merchant,
                installmentId
            });
            setEditAmount(linkedTx.amount.toString());
            setEditDate(linkedTx.date);
            setShowEditModal(true);
        } else {
            toast.error('Could not find the payment record to edit');
        }
        setOpenInstallmentMenuId(null);
    };

    const confirmEditPayment = async () => {
        if (!editingPayment || isEditingPayment) return;
        const newAmount = parseFloat(editAmount);
        if (isNaN(newAmount) || newAmount <= 0) {
            toast.error('Please enter a valid amount');
            return;
        }
        setIsEditingPayment(true);
        try {
            const result = await updateTransaction(editingPayment.transactionId, { date: editDate });
            if (!result.ok) return;
            toast.success(`Payment date updated to ${editDate}`);
            setShowEditModal(false);
            setEditingPayment(null);
        } finally { setIsEditingPayment(false); }
    };

    return (
        <>
            <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-pink-100 dark:border-pink-500/20 shadow-sm transition-all hover:border-pink-200 dark:hover:border-pink-500/40 relative overflow-hidden group">
                {/* Background Decor */}
                <div className="absolute right-0 top-0 p-24 bg-pink-500/5 blur-[60px] rounded-full pointer-events-none group-hover:bg-pink-500/10 transition-colors"></div>

                <div className="relative z-10">
                    {/* Header */}
                    <div className="flex justify-between items-start mb-3">
                        <div className="flex items-center gap-4">
                            <div className="p-3 rounded-xl bg-pink-50 dark:bg-pink-500/10 text-pink-500">
                                <ShoppingBag size={24} />
                            </div>
                            <div>
                                <div className="flex items-center gap-2 mb-1">
                                    <h3 className="font-bold text-lg text-purple-950 dark:text-white">
                                        {debt.name}
                                    </h3>
                                    <span className="px-1.5 py-0.5 rounded bg-pink-100 dark:bg-pink-500/10 text-pink-600 dark:text-pink-400 text-[9px] uppercase font-bold tracking-wide">
                                        BNPL
                                    </span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-xs text-purple-900/60 dark:text-[var(--color-text-muted)] font-medium">
                                        {subCollectionPlansFailed && displayPlans.length === 0 ? 'Plans unavailable' : <>{activePlans.length} Active Plan{activePlans.length !== 1 ? 's' : ''}</>}
                                    </span>
                                    {/* Spec C3: arrears are loud, and visible without
                                        expanding anything. A missed BNPL payment is
                                        accruing a late fee at the provider — it is the
                                        one thing on this card worth interrupting for. */}
                                    {providerSummary.overdueCount > 0 && (
                                        <span className="px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 text-[10px] font-bold border border-red-500/20">
                                            {providerSummary.overdueCount} overdue · ${providerSummary.overdueAmount.toFixed(2)}
                                        </span>
                                    )}
                                </div>
                            </div>
                            {/* Balance - moved to left */}
                            <div className="ml-4 pl-4 border-l border-pink-100 dark:border-white/10">
                                <div className="text-2xl font-black text-purple-950 dark:text-white leading-none">
                                    ${totalUtilization.toLocaleString()}
                                </div>
                                <div className="text-[9px] font-bold text-purple-900/40 dark:text-[var(--color-text-muted)] uppercase tracking-wider mt-0.5">
                                    Outstanding
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            {hasLegacyPlans && (
                                <p className="text-xs text-[var(--color-text-muted)] max-w-48">
                                    Legacy migration is paused. Your original plans are kept.
                                </p>
                            )}

                            {/* 3-Dot Menu */}
                            {(onEdit || onDelete) && (
                                <div className="relative">
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setShowMenu(!showMenu);
                                        }}
                                        className="p-1.5 rounded-lg hover:bg-pink-100 dark:hover:bg-white/10 text-pink-300 hover:text-pink-600 dark:text-white/30 dark:hover:text-white transition-all"
                                    >
                                        <MoreVertical size={18} />
                                    </button>
                                    {showMenu && (
                                        <div className="absolute right-0 top-full mt-1 w-32 py-1 rounded-xl bg-[var(--color-background-surface)] border border-pink-100 dark:border-white/10 shadow-lg z-20">
                                            {onEdit && (
                                                <button
                                                    onClick={() => {
                                                        onEdit();
                                                        setShowMenu(false);
                                                    }}
                                                    className="w-full px-3 py-2 text-left text-sm font-medium text-purple-900 dark:text-white hover:bg-pink-50 dark:hover:bg-white/5 flex items-center gap-2"
                                                >
                                                    <span className="material-symbols-outlined text-[16px]">edit</span>
                                                    Edit
                                                </button>
                                            )}
                                            {onDelete && (
                                                <button
                                                    onClick={() => {
                                                        onDelete(subCollectionPlans);
                                                        setShowMenu(false);
                                                    }}
                                                    className="w-full px-3 py-2 text-left text-sm font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                                                >
                                                    <Trash2 size={14} />
                                                    Delete
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Purchasing Power Bar - Full width */}
                    <div className="mb-6">
                        <div className="h-2 w-full bg-pink-100 dark:bg-white/10 rounded-full overflow-hidden">
                            <div
                                className="h-full bg-pink-500 rounded-full transition-all duration-500"
                                style={{ width: limit > 0 ? `${Math.min(utilizationPercent, 100)}%` : '0%' }}
                            ></div>
                        </div>
                        <div className="flex justify-between items-start text-[10px] font-bold text-purple-900/60 dark:text-[var(--color-text-muted)] mt-0.5 uppercase">
                            <span>Total Purchasing Power</span>
                            <div className="flex flex-col items-end gap-0.5">
                                <span>${limit > 0 ? (limit - totalUtilization).toLocaleString() : 'No Limit Set'} Available</span>
                                {onAddPlan && (
                                    <button
                                        onClick={onAddPlan}
                                        className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-pink-400 hover:text-white hover:bg-pink-400 font-bold text-[9px] transition-all normal-case"
                                    >
                                        <span className="material-symbols-outlined text-[10px]">add</span>
                                        Add Plan
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Active Plans List */}
                    {subCollectionPlansFailed && <p role="alert" className="mb-3 text-sm text-amber-600 dark:text-amber-400">
                        Could not load the latest plans. These may be out of date.
                    </p>}
                    <div className="space-y-3">
                        {activePlans.length === 0 ? (
                            !subCollectionPlansFailed && <div className="p-4 rounded-xl bg-pink-50 dark:bg-white/5 border border-dashed border-pink-200 dark:border-white/10 text-center text-xs font-bold text-pink-400 dark:text-pink-300/60">
                                No active plans. Time to shop responsibly!
                            </div>
                        ) : (
                            activePlans.map(plan => {
                                const isExpanded = expandedPlanId === plan.id;
                                // Spec C3: the oldest thing still owed, arrears first.
                                // This used to be `installments.find(pending)` — array
                                // order, not date order — so a plan whose installments
                                // were not stored chronologically pointed at the wrong
                                // one, and a missed payment was never called out at all.
                                const planSummary = summarisePlan(plan, todayStr);
                                const nextDue = planSummary.nextUnpaid;
                                const nextDueState = nextDue ? installmentState(nextDue, todayStr) : null;
                                // BL-O67: totalAmount can legitimately be 0 —
                                // AddDebtModal.generateInstallments falls back to
                                // `parseFloat(totalAmount) || 0` on a blank field.
                                // Dividing by it produced NaN, which flowed into
                                // the ring's strokeDasharray and the "%" label.
                                const progress = plan.totalAmount > 0
                                    ? ((plan.totalAmount - plan.remainingBalance) / plan.totalAmount) * 100
                                    : 0;

                                return (
                                    <div key={plan.id} className="rounded-xl border border-purple-100 dark:border-white/10 bg-purple-50/50 dark:bg-white/5 overflow-hidden transition-all">
                                        {/* Plan Summary Row */}
                                        <div
                                            onClick={() => togglePlan(plan.id)}
                                            className="p-4 flex items-center justify-between cursor-pointer hover:bg-white/50 dark:hover:bg-white/5 transition-colors"
                                        >
                                            <div className="flex items-center gap-3">
                                                {/* Circular Progress */}
                                                <div className="relative size-10 shrink-0">
                                                    <svg className="size-full -rotate-90" viewBox="0 0 36 36">
                                                        <path className="text-purple-200 dark:text-white/10" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeWidth="4" />
                                                        <path className="text-pink-500" strokeDasharray={`${progress}, 100`} d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeWidth="4" />
                                                    </svg>
                                                    <div className="absolute inset-0 flex items-center justify-center text-[8px] font-bold text-pink-500">
                                                        {Math.round(progress)}%
                                                    </div>
                                                </div>
                                                <div>
                                                    <div className="font-bold text-purple-950 dark:text-white text-sm flex items-center gap-1.5">
                                                        {/* Its own span, so the merchant name stays a text node
                                                            of its own now that the badge shares this row. */}
                                                        <span>{plan.merchant}</span>
                                                        {/* Spec C6: an interest-bearing plan says so, and says
                                                            how much. `principalAmount` is only written when the
                                                            payments exceed the purchase price, so its presence
                                                            IS the "this plan costs extra" signal. */}
                                                        {typeof plan.principalAmount === 'number' && plan.totalAmount > plan.principalAmount && (
                                                            <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[9px] font-bold uppercase tracking-wide">
                                                                +${(Math.round((plan.totalAmount - plan.principalAmount) * 100) / 100).toFixed(2)} {plan.apr ? 'interest' : 'above purchase price'}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-[10px] font-medium flex items-center gap-1">
                                                        {!nextDue ? (
                                                            <span className="text-emerald-500">All Paid!</span>
                                                        ) : nextDueState === 'overdue' ? (
                                                            <span className="text-red-500 font-bold">
                                                                Overdue: ${nextDue.amount} since {formatDateForDisplay(nextDue.dueDate)}
                                                            </span>
                                                        ) : (
                                                            <span className="text-purple-900/60 dark:text-[var(--color-text-muted)]">
                                                                Next: ${nextDue.amount} on {formatDateForDisplay(nextDue.dueDate)}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <div className="text-right">
                                                    <div className="font-bold text-purple-950 dark:text-white text-sm">${plan.remainingBalance.toFixed(2)}</div>
                                                    <div className="text-[9px] text-purple-900/60 dark:text-[var(--color-text-muted)]">remaining</div>
                                                </div>
                                                {/* 3-Dot Menu for Plan */}
                                                {/*
                                                  * No longer gated on `onEditPlan || onDeletePlan`. Refund
                                                  * comes from context rather than a prop, so the menu always
                                                  * has at least one item — which is what puts it on the
                                                  * payments screen too, where the card is rendered with no
                                                  * plan-management props at all. Returning something is a
                                                  * money event; you should be able to record it from the same
                                                  * place you record a payment.
                                                  */}
                                                {(
                                                    <div className="relative">
                                                        <button
                                                            aria-label={`Plan actions for ${plan.merchant}`}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setOpenPlanMenuId(openPlanMenuId === plan.id ? null : plan.id);
                                                            }}
                                                            className="p-1 rounded-lg hover:bg-pink-100 dark:hover:bg-white/10 text-purple-300 hover:text-pink-500 dark:text-white/30 dark:hover:text-white transition-all"
                                                        >
                                                            <MoreVertical size={14} />
                                                        </button>
                                                        {openPlanMenuId === plan.id && (
                                                            <div className="absolute right-0 top-full mt-1 w-32 py-1 rounded-xl bg-[var(--color-background-surface)] border border-pink-100 dark:border-white/10 shadow-lg z-20">
                                                                {onEditPlan && (
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            onEditPlan(plan);
                                                                            setOpenPlanMenuId(null);
                                                                        }}
                                                                        className="w-full px-3 py-1.5 text-left text-xs font-medium text-purple-900 dark:text-white hover:bg-pink-50 dark:hover:bg-white/5 flex items-center gap-2"
                                                                    >
                                                                        <span className="material-symbols-outlined text-[14px]">edit</span>
                                                                        Edit
                                                                    </button>
                                                                )}
                                                                <button
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        handleRefundPlan(plan);
                                                                    }}
                                                                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-500/10 flex items-center gap-2"
                                                                >
                                                                    <RotateCcw size={12} />
                                                                    Refund
                                                                </button>
                                                                {onDeletePlan && (
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            onDeletePlan(plan.id, plan);
                                                                            setOpenPlanMenuId(null);
                                                                        }}
                                                                        className="w-full px-3 py-1.5 text-left text-xs font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                                                                    >
                                                                        <Trash2 size={12} />
                                                                        Delete
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                                {isExpanded ? <ChevronUp size={16} className="text-pink-400" /> : <ChevronDown size={16} className="text-purple-300" />}
                                            </div>
                                        </div>

                                        {/* Installments Breakdown (Expanded) */}
                                        {isExpanded && (
                                            <div className="px-4 pb-4 pt-1 bg-white dark:bg-black/20 border-t border-purple-100 dark:border-white/5 space-y-2">
                                                <div className="text-[10px] font-bold text-purple-900/40 dark:text-white/40 uppercase tracking-wider mb-2 mt-2">Installments</div>
                                                {plan.installments.map((inst, idx) => {
                                                    const state = installmentState(inst, todayStr);
                                                    return (
                                                    <div key={inst.id} className={`flex items-center justify-between p-2 rounded-lg ${state === 'paid' ? 'opacity-50' : state === 'overdue' ? 'bg-red-500/5 hover:bg-red-500/10' : 'hover:bg-purple-50 dark:hover:bg-white/5'}`}>
                                                        <div className="flex items-center gap-3">
                                                            <div className={`size-2 rounded-full ${state === 'paid' ? 'bg-emerald-500' : state === 'overdue' ? 'bg-red-500' : 'bg-pink-500'}`}></div>
                                                            <div>
                                                                <div className={`text-xs font-bold flex items-center gap-1.5 ${state === 'paid' ? 'text-purple-900/60 dark:text-white/40 line-through' : 'text-purple-950 dark:text-white'}`}>
                                                                    Installment #{idx + 1}
                                                                    {state === 'overdue' && (
                                                                        <span className="px-1.5 py-0.5 rounded bg-red-500/10 text-red-500 text-[9px] font-bold uppercase tracking-wide">
                                                                            Overdue
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <div className={`text-[10px] ${state === 'overdue' ? 'text-red-500 font-medium' : 'text-purple-900/60 dark:text-[var(--color-text-muted)]'}`}>
                                                                    {state === 'overdue' ? 'was due ' : ''}{formatDateForDisplay(inst.dueDate)}
                                                                    {/* Spec C5. "Rescheduled" is derived from originalDueDate
                                                                        rather than stored as a status — see the note on
                                                                        rescheduleBNPLInstallment for why a status would
                                                                        have stopped this installment being counted. */}
                                                                    {inst.originalDueDate && (
                                                                        <span className="text-purple-900/40 dark:text-white/30">
                                                                            {' '}· moved from {formatDateForDisplay(inst.originalDueDate, { month: 'short', day: 'numeric' })}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            {inst.status === 'paid' && inst.paidDate && (
                                                                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium mr-1">
                                                                    Paid {formatDateForDisplay(inst.paidDate, { month: 'short', day: 'numeric' })}
                                                                </span>
                                                            )}
                                                            <span className={`text-xs font-bold ${inst.status === 'paid' ? 'text-emerald-500' : 'text-purple-950 dark:text-white'}`}>
                                                                ${inst.amount.toFixed(2)}
                                                            </span>
                                                            {inst.status === 'pending' && showPayButton && (
                                                                <button
                                                                    onClick={() => handlePayInstallment(debt.id, plan.id, inst.id, inst.amount, plan.merchant)}
                                                                    className="px-2 py-1 bg-emerald-500/10 hover:bg-emerald-500 text-emerald-500 hover:text-white rounded text-[10px] font-bold transition-all uppercase tracking-wide"
                                                                >
                                                                    Pay
                                                                </button>
                                                            )}
                                                            {/* An unpaid installment had no menu at all before C5 — the
                                                                only per-row action was Pay, on one of the two screens. */}
                                                            {inst.status === 'pending' && (
                                                                <div className="relative">
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setOpenInstallmentMenuId(openInstallmentMenuId === inst.id ? null : inst.id);
                                                                        }}
                                                                        className="p-1 rounded hover:bg-purple-100 dark:hover:bg-white/10 text-purple-300 hover:text-purple-600 transition-all"
                                                                        title="Installment options"
                                                                    >
                                                                        <MoreVertical size={12} />
                                                                    </button>
                                                                    {openInstallmentMenuId === inst.id && (
                                                                        <div className="absolute right-0 top-full mt-1 w-32 py-1 rounded-xl bg-[var(--color-background-surface)] border border-purple-100 dark:border-white/10 shadow-lg z-20">
                                                                            <button
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    handleReschedule(plan.id, inst, plan.merchant);
                                                                                }}
                                                                                className="w-full px-3 py-1.5 text-left text-xs font-medium text-purple-900 dark:text-white hover:bg-purple-50 dark:hover:bg-white/5 flex items-center gap-2"
                                                                            >
                                                                                <CalendarClock size={12} />
                                                                                Reschedule
                                                                            </button>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            )}
                                                            {inst.status === 'paid' && (
                                                                <div className="flex items-center gap-1">
                                                                    <CheckCircle size={14} className="text-emerald-500" />
                                                                    <div className="relative">
                                                                        <button
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                setOpenInstallmentMenuId(openInstallmentMenuId === inst.id ? null : inst.id);
                                                                            }}
                                                                            className="p-1 rounded hover:bg-purple-100 dark:hover:bg-white/10 text-purple-300 hover:text-purple-600 transition-all"
                                                                            title="Edit payment"
                                                                        >
                                                                            <MoreVertical size={12} />
                                                                        </button>
                                                                        {openInstallmentMenuId === inst.id && (
                                                                            <div className="absolute right-0 top-full mt-1 w-24 py-1 rounded-xl bg-[var(--color-background-surface)] border border-purple-100 dark:border-white/10 shadow-lg z-20">
                                                                                <button
                                                                                    onClick={(e) => {
                                                                                        e.stopPropagation();
                                                                                        handleEditPaidInstallment(inst.id, plan.merchant);
                                                                                    }}
                                                                                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-purple-900 dark:text-white hover:bg-purple-50 dark:hover:bg-white/5 flex items-center gap-2"
                                                                                >
                                                                                    <Edit2 size={12} />
                                                                                    Edit
                                                                                </button>
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                    {historicalPlans.length > 0 && <div className="mt-4">
                        <button type="button" onClick={() => setShowHistory(!showHistory)} aria-expanded={showHistory}
                            className="text-sm font-bold text-purple-700 dark:text-purple-300">
                            Plan history ({historicalPlans.length})
                        </button>
                        {showHistory && <div className="mt-3 space-y-3">{historicalPlans.map(plan => <section key={plan.id}
                            aria-label={`History for ${plan.merchant}`} className="rounded-xl border border-purple-100 dark:border-white/10 p-4 text-sm">
                            <div className="flex justify-between gap-3"><strong>{plan.merchant}</strong><span className="capitalize">{plan.status === 'refunded' ? 'Refunded' : plan.status === 'completed' ? 'Completed' : 'Cancelled'}</span></div>
                            {plan.refundedDate && <p className="text-xs mt-1">Refund recorded {formatDateForDisplay(plan.refundedDate)}</p>}
                            <ul className="my-3 space-y-1">{plan.installments.map(installment => <li key={installment.id} className="flex justify-between gap-3">
                                <span>{formatDateForDisplay(installment.dueDate)} · {formatCurrency(installment.amount)}</span>
                                <span>{installment.status === 'paid' ? 'Paid' : installment.status === 'cancelled' ? 'Cancelled' : 'Pending'}</span>
                            </li>)}</ul>
                            {plan.status === 'completed' && <button type="button" onClick={() => handleRefundPlan(plan)} className="font-bold text-purple-700 dark:text-purple-300">Refund completed plan</button>}
                            {plan.status === 'refunded' && plan.refundTransactionId && <button type="button" disabled={undoingRefund !== null}
                                onClick={async () => {
                                    if (undoingRefund) return;
                                    setUndoingRefund(plan.id);
                                    try { await deleteTransaction(plan.refundTransactionId!); } finally { setUndoingRefund(null); }
                                }} className="font-bold text-purple-700 dark:text-purple-300 disabled:opacity-50">{undoingRefund === plan.id ? 'Undoing…' : 'Undo refund'}</button>}
                        </section>)}</div>}
                    </div>}
                </div>
            </div>

            {/* Payment Date Modal */}
            {showPaymentModal && pendingPayment && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-[var(--color-background-surface)] rounded-2xl p-6 max-w-sm w-full border border-[var(--color-surface-border)] shadow-2xl">
                        <h2 className="text-lg font-bold text-[var(--color-text-main)] mb-4 flex items-center gap-2">
                            <span className="material-symbols-outlined text-emerald-500">payments</span>
                            Record Payment
                        </h2>
                        <div className="space-y-4">
                            <div className="p-3 rounded-xl bg-pink-50 dark:bg-pink-500/10 border border-pink-100 dark:border-pink-500/20">
                                <div className="text-xs text-pink-600 dark:text-pink-400 font-medium mb-1">{pendingPayment.merchant}</div>
                                <div className="text-2xl font-black text-pink-600 dark:text-pink-400">${pendingPayment.amount.toFixed(2)}</div>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                                    Pay from account
                                    <select aria-label="Pay from account" value={paymentAccountId} disabled={isPaying}
                                        onChange={event => setPaymentAccountId(event.target.value)}
                                        className="mt-2 w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)]">
                                        <option value="">Choose an account</option>
                                        {paymentAccounts.map(account => <option key={account.id} value={account.id}>{account.name} ({formatCurrency(account.balance)})</option>)}
                                    </select>
                                </label>
                                <p className="text-xs text-[var(--color-text-muted)]">{paymentAccounts.length === 0
                                    ? 'Add a cash account in Dashboard before recording this payment.'
                                    : 'This payment will reduce the selected account balance.'}</p>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">When was this paid?</label>
                                <input
                                    type="date"
                                    value={paymentDate}
                                    disabled={isPaying}
                                    onChange={(e) => setPaymentDate(e.target.value)}
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                />
                            </div>
                            <div className="flex gap-3">
                                <button
                                    onClick={() => { setShowPaymentModal(false); setPendingPayment(null); }}
                                    disabled={isPaying}
                                    className="flex-1 px-4 py-3 rounded-xl bg-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold hover:opacity-80 transition-all"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={confirmPayment}
                                    disabled={isPaying || !hasPaymentAccount}
                                    className="flex-1 px-4 py-3 rounded-xl bg-emerald-500 text-white font-bold hover:bg-emerald-600 transition-all flex items-center justify-center gap-2"
                                >
                                    <CheckCircle size={16} />
                                    Confirm
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Refund Modal (spec C4) */}
            {showRefundModal && pendingRefund && refundSplit && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-[var(--color-background-surface)] rounded-2xl p-6 max-w-sm w-full border border-[var(--color-surface-border)] shadow-2xl">
                        <h2 className="text-lg font-bold text-[var(--color-text-main)] mb-4 flex items-center gap-2">
                            <RotateCcw size={18} className="text-amber-500" />
                            Refund Plan
                        </h2>
                        <div className="space-y-4">
                            {refundReady ? <>
                            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-100 dark:border-amber-500/20">
                                <div className="text-xs text-amber-700 dark:text-amber-400 font-medium mb-1">{pendingRefund.merchant}</div>
                                <div className="text-2xl font-black text-amber-700 dark:text-amber-400">
                                    ${refundSplit.total.toFixed(2)}
                                </div>
                                <div className="text-[11px] text-amber-700/70 dark:text-amber-400/70 font-medium">
                                    coming back to you
                                </div>
                            </div>

                            {/* Say what will happen. All three parts, before the click. */}
                            <ul className="space-y-1.5 text-xs text-[var(--color-text-muted)]">
                                {pendingRefund.cancelCount > 0 ? (
                                    <li className="flex gap-2">
                                        <span className="text-amber-500 font-bold">·</span>
                                        <span>
                                            <strong className="text-[var(--color-text-main)]">
                                                {pendingRefund.cancelCount} unpaid installment{pendingRefund.cancelCount === 1 ? '' : 's'}
                                            </strong>{' '}
                                            (${pendingRefund.cancelAmount.toFixed(2)}) will be cancelled — you stop being asked for them.
                                        </span>
                                    </li>
                                ) : (
                                    <li className="flex gap-2">
                                        <span className="text-amber-500 font-bold">·</span>
                                        <span>Nothing is left unpaid, so there is nothing to cancel.</span>
                                    </li>
                                )}
                                {refundSplit.total > 0 ? (
                                    <li className="flex gap-2">
                                        <span className="text-amber-500 font-bold">·</span>
                                        <span>
                                            The <strong className="text-[var(--color-text-main)]">${refundSplit.total.toFixed(2)}</strong>{' '}
                                            coming back is logged as income and taken back off your Debt budget.
                                        </span>
                                    </li>
                                ) : refundSplit.paid > 0 ? (
                                    <li className="flex gap-2">
                                        <span className="text-amber-500 font-bold">·</span>
                                        <span>No money comes back, so nothing is logged as income.</span>
                                    </li>
                                ) : (
                                    <li className="flex gap-2">
                                        <span className="text-amber-500 font-bold">·</span>
                                        <span>You have not paid anything yet, so no money is credited back.</span>
                                    </li>
                                )}
                                <li className="flex gap-2">
                                    <span className="text-amber-500 font-bold">·</span>
                                    <span>The plan moves to history and stops counting towards your balance and upcoming payments. Undo refund in history to restore the cancelled installments and reverse the refund.</span>
                                </li>
                            </ul>
                            </> : <p role="status" className="text-sm text-[var(--color-text-muted)]">
                                {subCollectionPlansFailed
                                    ? 'Could not load this plan. Close this and try again.'
                                    : refundReadsReady && !refundPaymentsReady
                                        ? "A payment on this plan has no record, so this refund can't run yet. It could give money back twice. If you just deleted a payment, close this and try again in a minute. If this stays, nothing is wrong with your balances, and this plan needs a repair."
                                        : 'Loading the latest plan and payments. This needs a connection.'}
                            </p>}

                            <div>
                                <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">When was it refunded?</label>
                                <input
                                    type="date"
                                    value={refundDate}
                                    disabled={isRefunding}
                                    onChange={(e) => setRefundDate(e.target.value)}
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold focus:outline-none focus:ring-2 focus:ring-amber-500"
                                />
                            </div>
                            {/* B6: where each amount goes, before the click. */}
                            {refundReady && refundSplit.parts.length > 0 && <div>
                                <p className="text-sm font-bold text-[var(--color-text-main)] mb-1">Where the money goes</p>
                                <ul aria-label="Where the money goes" className="space-y-1 text-sm text-[var(--color-text-main)]">
                                    {refundSplit.parts.map(part => <li key={`${part.destination.kind}:${part.destination.id}`}>
                                        {`${formatCurrency(part.amount)} back to ${destinationName(part.destination)}${part.destination.kind === 'card' ? ', lowering what it owes' : ''}`}
                                    </li>)}
                                </ul>
                            </div>}
                            {refundReady && refundSplit.unrecorded.length > 0 && <div>
                                <p className="text-sm font-bold text-[var(--color-text-main)] mb-1">Paid with no recorded source</p>
                                <ul aria-label="Paid with no recorded source" className="space-y-1 text-xs text-[var(--color-text-muted)]">
                                    {refundSplit.unrecorded.map((row, index) => <li key={`${row.installmentId}-${index}`}>
                                        {`${formatCurrency(row.amount)} due ${formatDateForDisplay(row.dueDate)}: ${unrecordedReason[row.reason]}`}
                                    </li>)}
                                </ul>
                                <label className="block text-sm font-bold mt-2">Unrecorded payments go back to
                                    <select aria-label="Unrecorded payments go back to" value={refundUnrecordedTo} disabled={isRefunding} onChange={event => {
                                        setRefundUnrecordedTo(event.target.value);
                                        setRefundPickName(pickOptions.find(option => option.value === event.target.value)?.name ?? '');
                                        setRefundPickGone(null);
                                    }} className="w-full mt-2 p-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)]">
                                        <option value="">No money came back</option>
                                        {refundAccounts.map(account => <option key={account.id} value={`account:${account.id}`}>{account.name} ({formatCurrency(account.balance)})</option>)}
                                        {refundCards.map(card => <option key={card.id} value={`card:${card.id}`}>{card.name} (card)</option>)}
                                    </select>
                                </label>
                                {refundPickGone && !refundUnrecordedTo && <p role="status" className="text-xs font-bold text-amber-700 dark:text-amber-400 mt-1">
                                    {`${refundPickGone} is no longer there, so this is back to "No money came back". Pick again if the money came back.`}
                                </p>}
                                <p className="text-xs text-[var(--color-text-muted)] mt-1">
                                    {unrecordedTo
                                        ? `${formatCurrency(refundSplit.unrecordedAmount)} goes to ${destinationName(unrecordedTo)}.`
                                        : `The app does not know where this ${formatCurrency(refundSplit.unrecordedAmount)} came from, so it records that none of it came back. Pick a place if it did.`}
                                </p>
                            </div>}
                            <div className="flex gap-3">
                                <button
                                    onClick={() => { setShowRefundModal(false); setRefundSelection(null); }}
                                    disabled={isRefunding}
                                    className="flex-1 px-4 py-3 rounded-xl bg-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold hover:opacity-80 transition-all disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={confirmRefund}
                                    disabled={isRefunding || !refundReady}
                                    className="flex-1 px-4 py-3 rounded-xl bg-amber-500 text-white font-bold hover:bg-amber-600 transition-all flex items-center justify-center gap-2 disabled:opacity-60"
                                >
                                    <RotateCcw size={16} />
                                    {isRefunding ? 'Refunding…' : 'Refund'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Reschedule Modal (spec C5) */}
            {showRescheduleModal && pendingReschedule && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-[var(--color-background-surface)] rounded-2xl p-6 max-w-sm w-full border border-[var(--color-surface-border)] shadow-2xl">
                        <h2 className="text-lg font-bold text-[var(--color-text-main)] mb-4 flex items-center gap-2">
                            <CalendarClock size={18} className="text-purple-500" />
                            Reschedule Installment
                        </h2>
                        <div className="space-y-4">
                            <div className="p-3 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/20">
                                <div className="text-xs text-purple-600 dark:text-purple-400 font-medium mb-1">{pendingReschedule.merchant}</div>
                                <div className="text-2xl font-black text-purple-700 dark:text-purple-300">${pendingReschedule.amount.toFixed(2)}</div>
                                <div className="text-[11px] text-purple-700/70 dark:text-purple-300/70 font-medium">
                                    currently due {formatDateForDisplay(pendingReschedule.dueDate)}
                                </div>
                            </div>

                            {/* Say what does NOT move. That is the whole point of
                                this action existing separately from Edit Plan,
                                which regenerates the entire schedule. */}
                            <p className="text-xs text-[var(--color-text-muted)]">
                                Only this installment's date moves. The amount, the other installments and the
                                plan's balance stay exactly as they are.
                            </p>

                            <div>
                                <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">New due date</label>
                                <input
                                    type="date"
                                    value={rescheduleDate}
                                    disabled={isRescheduling}
                                    aria-label="New due date"
                                    onChange={(e) => setRescheduleDate(e.target.value)}
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold focus:outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>
                            <div className="flex gap-3">
                                <button
                                    onClick={() => { setShowRescheduleModal(false); setPendingReschedule(null); }}
                                    disabled={isRescheduling}
                                    className="flex-1 px-4 py-3 rounded-xl bg-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold hover:opacity-80 transition-all disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={confirmReschedule}
                                    disabled={isRescheduling || !rescheduleDate || rescheduleDate === pendingReschedule.dueDate}
                                    className="flex-1 px-4 py-3 rounded-xl bg-purple-500 text-white font-bold hover:bg-purple-600 transition-all flex items-center justify-center gap-2 disabled:opacity-60"
                                >
                                    <CalendarClock size={16} />
                                    {isRescheduling ? 'Moving…' : 'Move Date'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit Payment Modal */}
            {showEditModal && editingPayment && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-[var(--color-background-surface)] rounded-2xl p-6 max-w-sm w-full border border-[var(--color-surface-border)] shadow-2xl">
                        <h2 className="text-lg font-bold text-[var(--color-text-main)] mb-4 flex items-center gap-2">
                            <Edit2 size={18} className="text-purple-500" />
                            Edit Payment
                        </h2>
                        <div className="space-y-4">
                            <div className="p-3 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/20">
                                <div className="text-xs text-purple-600 dark:text-purple-400 font-medium mb-1">{editingPayment.merchant}</div>
                                <div className="text-sm text-purple-900 dark:text-purple-300">Original: ${editingPayment.amount.toFixed(2)} on {editingPayment.date}</div>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">Amount Paid</label>
                                <div className="relative">
                                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] font-bold">$</span>
                                    <input
                                        type="number"
                                        step="0.01"
                                        value={editAmount}
                                        readOnly
                                        onChange={(e) => setEditAmount(e.target.value)}
                                        className="w-full px-4 py-3 pl-8 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">Payment Date</label>
                                <input
                                    type="date"
                                    value={editDate}
                                    disabled={isEditingPayment}
                                    onChange={(e) => setEditDate(e.target.value)}
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold focus:outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>
                            <div className="flex gap-3">
                                <button
                                    onClick={() => { setShowEditModal(false); setEditingPayment(null); }}
                                    disabled={isEditingPayment}
                                    className="flex-1 px-4 py-3 rounded-xl bg-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold hover:opacity-80 transition-all"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={confirmEditPayment}
                                    disabled={isEditingPayment}
                                    className="flex-1 px-4 py-3 rounded-xl bg-purple-500 text-white font-bold hover:bg-purple-600 transition-all flex items-center justify-center gap-2"
                                >
                                    <CheckCircle size={16} />
                                    Save Changes
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default BNPLProviderCard;
