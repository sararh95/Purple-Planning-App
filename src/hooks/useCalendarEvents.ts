import { useMemo } from 'react';
import { Transaction, Subscription, Debt, Budget, BNPLPlan, BNPLInstallment, TransactionType } from '../types';
import { formatLocalDateString, monthKeyOf } from '../utils/dateUtils';
import { subscriptionPaymentStatus } from '../utils/subscriptionMatching';
import { subscriptionCostOn } from '../utils/subscriptionUtils';
import { isDebtPayment, paymentStatusFor, debtOccurrenceStatus } from '../utils/paymentStatus';

interface CalendarEvent {
    id: string;
    description: string;
    amount: number;
    category: string;
    type: TransactionType;
    isRecurring: boolean;
    eventType: 'transaction' | 'bill' | 'subscription' | 'bnpl' | 'projected' | 'budget';
    isPaid: boolean;
    paidOnDate?: string; // Date of the payment transaction
    date: string; // YYYY-MM-DD
}

export interface ObligationItem {
    id: string;
    name: string;
    amount: number;
    paidAmount: number;
    type: 'bill' | 'subscription' | 'debt' | 'budget';
    isPaid: boolean;
    paidOnDate?: string;
    dueDate?: string;
    category?: string;
}

interface MonthlyStats {
    totalExpected: number;
    totalPaid: number;
    remaining: number;
    breakdown: ObligationItem[];
}

interface UseCalendarEventsProps {
    transactions: Transaction[];
    subscriptions: Subscription[];
    debts: Debt[];
    budgets: Budget[];
    currentDate: Date;
    bnplPlans: BNPLPlan[]; // New prop for global plans
}

export const useCalendarEvents = ({
    transactions,
    subscriptions,
    debts,
    budgets,
    currentDate,
    bnplPlans
}: UseCalendarEventsProps) => {

    const currentMonth = currentDate.getMonth();
    const currentYear = currentDate.getFullYear();
    /**
     * The month every debt-payment lookup is scoped to — spec A5.
     *
     * Hook-level on purpose: the calendar and the obligations summary are
     * separate `useMemo`s, and BL-O121 was in part that each had its own idea of
     * which month counted. One key, both views.
     */
    const monthKey = monthKeyOf(currentDate);
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    /** The month that holds today: the only one an overdue installment is carried into (BL-O185). */
    const todayKey = monthKeyOf(new Date());
    /**
     * BL-O185: the plans whose installments belong on this month's card and
     * calendar. The caller passes every plan record, so a plan does not vanish,
     * with the payments already made on it, the moment its last installment is
     * paid. A refunded or cancelled plan stays out, as it did while the caller
     * passed active plans only: Sara has not ruled on how a refund should show.
     */
    const showsPlan = (plan: BNPLPlan) => plan.status === 'active' || plan.status === 'completed';

    const eventsByDay = useMemo(() => {
        const map = new Map<number, CalendarEvent[]>();
        const currentYearStr = currentYear.toString();
        const currentMonthStr = (currentMonth + 1).toString().padStart(2, '0');

        // OPTIMIZATION: Pre-filter transactions to only strict relevant window (Current & Previous Month)
        // This prevents O(N*M) iteration over entire history for every subscription
        const relevantTransactions = transactions.filter(t => {
            const [tYear, tMonth] = t.date.split('-').map(Number);
            // Include Current Month
            if (tYear === currentYear && (tMonth - 1) === currentMonth) return true;
            // Include Previous Month (for late payments or processing delays)
            if (tYear === currentYear && (tMonth - 1) === (currentMonth - 1)) return true;
            // Handle Year Boundary (Dec -> Jan)
            if (currentMonth === 0 && tYear === (currentYear - 1) && tMonth === 12) return true;

            return false;
        });

        const subscriptionMatches = subscriptions.map(sub => ({ sub, matches: subscriptionPaymentStatus(sub, transactions, currentYear, currentMonth, subscriptions) }));
        const representedPayments = new Set(subscriptionMatches.flatMap(({ matches }) => matches.flatMap(m => m.payments.filter(t => t.date === m.projectedDate).map(t => t.id))));
        const isSubscriptionPayment = (t: Transaction) => representedPayments.has(t.id);

        /**
         * Is this transaction already shown as a debt event, and therefore not
         * also an ordinary transaction row?
         *
         * The SIXTH copy of the BL-O121 guess lived here, and it carried a hole
         * the others did not: its linked branch returned true without checking
         * `type`, so an INCOME row carrying `linkedDebtId` — every month of a
         * loan disbursement (BL-O107) — was silently dropped from the calendar.
         * The shared rule requires an expense, so that money is visible again.
         */
        const isKnownDebtPayment = (t: Transaction) => debts.some(d => (d.type === 'bnpl' || d.balance > 0) && isDebtPayment(d, t));

        // 1. Add Transactions (Actuals) - but SKIP those that are payments for subscriptions/debts
        relevantTransactions.forEach(t => {
            const dateParts = t.date.split('-');
            const txYear = parseInt(dateParts[0], 10);
            const txMonth = parseInt(dateParts[1], 10) - 1; // 0-indexed
            const txDay = parseInt(dateParts[2], 10);

            if (txMonth === currentMonth && txYear === currentYear) {
                // Skip if this transaction is a payment for a known subscription or debt
                if (isSubscriptionPayment(t) || isKnownDebtPayment(t)) {
                    return; // Skip this transaction
                }

                const day = txDay;
                const current = map.get(day) || [];

                let eventType: CalendarEvent['eventType'] = 'transaction';
                // Detect if transaction is linked to a debt/bill
                if (t.linkedDebtId) {
                    const debt = debts.find(d => d.id === t.linkedDebtId);
                    if (debt?.type === 'bnpl') eventType = 'bnpl';
                    else if (debt) eventType = 'bill';
                } else if (t.isRecurring) {
                    eventType = 'bill';
                }

                current.push({
                    id: t.id,
                    description: t.description,
                    amount: t.amount,
                    category: t.category,
                    type: t.type,
                    isRecurring: t.isRecurring || false,
                    eventType,
                    isPaid: true, // Actual transactions are always "paid"
                    date: t.date
                });
                map.set(day, current);
            }
        });

        // 2. Subscription projections use the same remaining amounts as obligations and cash.
        subscriptionMatches.forEach(({ sub: s, matches }) => matches.forEach(match => {
            const day = Number(match.projectedDate.slice(-2));
            const current = map.get(day) || [];
            current.push({ id: `sub-${s.id}-${day}`, description: s.name, amount: match.isPaid ? match.paidAmount : match.remaining,
                category: s.category, type: 'expense', isRecurring: true, eventType: 'subscription', isPaid: match.isPaid,
                paidOnDate: match.matchedPayment?.date, date: match.projectedDate });
            map.set(day, current);
        }));

        // 3. Add Budgets (Projected)
        budgets.forEach(b => {
            const isPaid = (b as any).spent !== undefined ? (b as any).spent >= b.limit : false;
            if (b.dueDate) {
                const day = Math.min(b.dueDate, daysInMonth);
                const current = map.get(day) || [];
                current.push({
                    id: `budget-${b.category}`,
                    description: `${b.category} Budget`,
                    amount: b.limit,
                    category: 'Budget',
                    type: 'expense',
                    isRecurring: true,
                    eventType: 'budget',
                    isPaid,
                    date: `${currentYearStr}-${currentMonthStr}-${day.toString().padStart(2, '0')}`
                });
                map.set(day, current);
            }
        });

        // 4. Add Debts (Projected)
        debts.forEach(d => {
            // BL-O115: a BNPL provider is billed by its INSTALLMENTS, in step 5
            // below. Falling through to here as well put its `minPayment` on the
            // calendar a second time — the same money, counted twice in one
            // month. The monthly-obligations builder further down this same file
            // already skipped BNPL for exactly this reason ("we handle plans
            // separately"); this loop never got the same guard, so the two views
            // of one month disagreed.
            //
            // Reachable, not theoretical: a provider auto-created from a `bnpl`
            // ACCOUNT inherits `dueDate`, `frequency` and `startDate` from it
            // (FinanceContext's account auto-sync), which satisfies both
            // branches below.
            if (d.type === 'bnpl') return;

            // Spec A5 / BL-O121. `getDebtPayment` used to live here: description
            // contains the debt name AND amount within $10 AND a month window
            // whose own comment admitted it was "Prev month logic simplified".
            // It ignored `linkedDebtId` — the exact link it was approximating —
            // and the obligations builder further down this same file had a
            // second copy of the same idea that scanned a different list, so one
            // month could read paid on the calendar and unpaid in the summary.
            const status = paymentStatusFor(d, transactions, monthKey);
            if (d.balance <= 0) return;

            for (const occurrence of debtOccurrenceStatus(d, transactions, monthKey)) {
                if (!occurrence.date) continue;
                const day = Number(occurrence.date.slice(-2));
                const current = map.get(day) || [];
                current.push({
                    id: `debt-${d.id}-${occurrence.key}`,
                    description: `${d.name} ${occurrence.targetOnly ? 'Monthly Target' : 'Payment'}`,
                    amount: occurrence.amount, category: 'Debt', type: 'expense', isRecurring: true,
                    eventType: 'bill', isPaid: occurrence.isPaid, paidOnDate: occurrence.paidOnDate, date: occurrence.date
                });
                map.set(day, current);
            }
            // Add Projected Installments (Legacy/Migration support).
            // The `d.type !== 'bnpl'` this used to carry is now redundant — the
            // early return above covers it, and `tsc` said so, which is a small
            // proof that the new guard subsumes the old one rather than sitting
            // beside it.
            // Stored payoff previews are not additional obligations. The live
            // occurrence schedule above is the only projected debt calendar.

        });

        // 5. Add Global BNPL Plans (active and finished). Each installment sits on
        // its own due date only: the calendar has no day this month for one due
        // last month, so the overdue carry below is the obligations card's alone.
        bnplPlans.forEach(plan => {
            if (!showsPlan(plan)) return;
            // Find provider (debt) for name
            const provider = debts.find(d => d.id === plan.debtId);
            const providerName = provider ? provider.name : 'Unknown Provider';

            plan.installments.forEach(inst => {
                if (inst.status === 'cancelled') return;
                // Parse due date
                const [y, m, dayPart] = inst.dueDate.split('-').map(Number);
                const dueDate = new Date(y, m - 1, dayPart);

                if (dueDate.getMonth() === currentMonth && dueDate.getFullYear() === currentYear) {
                    const day = dueDate.getDate();
                    const current = map.get(day) || [];
                    current.push({
                        id: `bnpl/${plan.debtId}/${plan.id}/${inst.id}`,
                        description: `${plan.merchant} (${providerName})`,
                        amount: inst.amount,
                        category: 'BNPL',
                        type: 'expense',
                        isRecurring: true,
                        isPaid: inst.status === 'paid',
                        eventType: 'bnpl',
                        date: inst.dueDate
                    });
                    map.set(day, current);
                }
            });
        });

        return map;
    }, [transactions, subscriptions, debts, budgets, bnplPlans, currentMonth, currentYear, daysInMonth]);

    // Calculate Totals using Source Data (Deduplicated)
    const monthlyStats = useMemo(() => {
        let totalExpected = 0;
        let totalPaid = 0;
        const breakdown: ObligationItem[] = [];

        subscriptions.forEach(s => {
            subscriptionPaymentStatus(s, transactions, currentYear, currentMonth, subscriptions).forEach(match => {
                const amount = subscriptionCostOn(s, match.projectedDate);
                totalExpected += amount;
                totalPaid += match.paidAmount;
                breakdown.push({ id: `sub-${s.id}-${match.projectedDate}`, name: s.name, amount,
                    paidAmount: match.paidAmount, type: 'subscription', isPaid: match.isPaid,
                    paidOnDate: match.matchedPayment?.date, dueDate: match.projectedDate, category: s.category });
            });
        });

        // 2. Debts (Regular Minimum Payments)
        debts.forEach(d => {
            // For BNPL providers, we handle plans separately (below)
            if (d.type === 'bnpl') return;

            const occurrences = debtOccurrenceStatus(d, transactions, monthKey);
            for (const occurrence of occurrences) {
                totalExpected += occurrence.amount;
                totalPaid += occurrence.paidAmount;
                breakdown.push({
                    id: occurrence.key === 'monthly' ? `debt-${d.id}` : `debt-${d.id}-${occurrence.key}`,
                    name: `${d.name}${occurrence.targetOnly ? ' (monthly target)' : ''}`,
                    amount: occurrence.amount, paidAmount: occurrence.paidAmount, type: 'debt',
                    isPaid: occurrence.isPaid, paidOnDate: occurrence.paidOnDate, dueDate: occurrence.date, category: 'Debt'
                });
            }
        });
        // 3. BNPL Plans (Global Subscription)
        //
        // BL-O185. An installment counts in the month it is due. Two more, so
        // that Remaining matches what Safe-to-Spend holds (`cashAvailability`:
        // every pending installment due by the end of this month):
        // - Overdue (DEBT_SPEC C3): still unpaid from an earlier month. Carried
        //   into the month that holds TODAY only, because that is when it is
        //   owed. Its own month still lists it, as history; a future month
        //   does not repeat it.
        // - Paid late: due in an earlier month, paid in this one. Counted as
        //   paid here, where the money left, so paying an overdue installment
        //   raises Paid instead of shrinking Total Expected.
        bnplPlans.forEach(plan => {
            if (!showsPlan(plan)) return;
            // Find provider (debt) for name
            const provider = debts.find(d => d.id === plan.debtId);
            const providerName = provider ? provider.name : 'Unknown Provider';

            plan.installments.forEach(inst => {
                if (inst.status === 'cancelled') return;
                const dueKey = inst.dueDate.slice(0, 7);
                const isPaid = inst.status === 'paid';
                const overdue = !isPaid && dueKey < monthKey && monthKey === todayKey;
                const paidLate = isPaid && dueKey < monthKey && inst.paidDate?.slice(0, 7) === monthKey;
                if (dueKey === monthKey || overdue || paidLate) {
                    totalExpected += inst.amount;
                    if (isPaid) totalPaid += inst.amount;

                    breakdown.push({
                        id: `bnpl/${plan.debtId}/${plan.id}/${inst.id}`,
                        name: `${plan.merchant} (${providerName})${overdue ? ' · overdue' : ''}`,
                        amount: inst.amount,
                        paidAmount: isPaid ? inst.amount : 0,
                        type: 'bill', // treat as bill/debt
                        isPaid,
                        dueDate: inst.dueDate,
                        category: 'BNPL'
                    });
                }
            });
        });

        // 4. Budgets
        budgets.forEach(b => {
            // Only count if it has a limit > 0
            if (b.limit > 0) {
                totalExpected += b.limit;
                const spent = (b as any).spent || 0;
                // For budgets, "paid" represents the amount SPENT so far relative to the goal
                // But for "Bills/Obligations", budget usually means a committed amount.
                // Here we track it as an obligation.
                const paid = Math.min(spent, b.limit);
                totalPaid += paid; // This metric tracks adherence/utilization

                breakdown.push({
                    id: b.id || `budget-${b.category}`,
                    name: `${b.category} Budget`,
                    amount: b.limit,
                    paidAmount: paid,
                    type: 'budget',
                    isPaid: spent >= b.limit, // "Paid" means fully utilized/met? Or funded? Typically budgets are ongoing.
                    dueDate: undefined,
                    category: b.category
                });
            }
        });

        // Sort breakdown
        breakdown.sort((a, b) => {
            // Sort by type first
            if (a.type !== b.type) return a.type.localeCompare(b.type);
            // Then by name
            return a.name.localeCompare(b.name);
        });

        return {
            totalExpected,
            totalPaid,
            remaining: totalExpected - totalPaid,
            breakdown
        };
    }, [transactions, subscriptions, debts, budgets, bnplPlans, currentMonth, currentYear, todayKey]);

    return { eventsByDay, monthlyStats };
};
