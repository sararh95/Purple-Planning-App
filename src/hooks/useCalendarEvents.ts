import { useMemo } from 'react';
import { Transaction, Subscription, Debt, Budget, BNPLPlan, TransactionType } from '../types';
import { monthKeyOf } from '../utils/dateUtils';
import { subscriptionPaymentStatus, type SubscriptionMatch } from '../utils/subscriptionMatching';
import { subscriptionCostOn } from '../utils/subscriptionUtils';
import { isDebtPayment, debtOccurrenceStatus } from '../utils/paymentStatus';
import { budgetsBesideBills, type BudgetBill } from '../utils/budgetBills';

export interface CalendarEvent {
    id: string;
    description: string;
    amount: number;
    category: string;
    type: TransactionType;
    isRecurring: boolean;
    eventType: 'transaction' | 'debt-payment' | 'bill' | 'subscription' | 'bnpl' | 'projected' | 'budget';
    isDebtDue?: true;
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

        const subscriptionMatches = subscriptions.map(sub => ({ sub, matches: subscriptionPaymentStatus(sub, transactions, currentYear, currentMonth, subscriptions) }));
        const assignedSubscriptionPayments = new Map<string, SubscriptionMatch>();
        for (const { matches } of subscriptionMatches) {
            for (const match of matches) {
                for (const payment of match.payments) {
                    assignedSubscriptionPayments.set(payment.id, match);
                }
            }
        }

        const ordinaryDebts = debts.filter(debt => debt.type !== 'bnpl');
        const providers = debts.filter(debt => debt.type === 'bnpl');
        const installmentPaymentIds = new Set(bnplPlans.flatMap(
            plan => plan.installments.flatMap(installment => installment.transactionIds ?? []),
        ));
        const actualPaymentIds = new Set<string>();
        const paymentsByDebt = new Map<string, Transaction[]>();

        // 1. Add saved transactions on their own dates.
        transactions.forEach(t => {
            const [year, month, day] = t.date.split('-').map(part => parseInt(part, 10));
            if (year !== currentYear || month !== currentMonth + 1) return;

            const linkedDebt = t.linkedDebtId ? debts.find(debt => debt.id === t.linkedDebtId) : undefined;
            const ordinaryMatches = ordinaryDebts.filter(debt => isDebtPayment(debt, t));
            const subscriptionMatch = assignedSubscriptionPayments.get(t.id);
            // A paid occurrence accounts for the expense in a debt-name collision.
            // A partial occurrence shows only the remainder, so keep its off-date expense.
            if (subscriptionMatch && (t.date === subscriptionMatch.projectedDate ||
                (subscriptionMatch.isPaid && ordinaryMatches.length > 0))) return;

            const confirmedInstallment = linkedDebt?.type === 'bnpl' || t.linkedPlanId ||
                t.linkedInstallmentId || installmentPaymentIds.has(t.id);
            const hasSubscriptionOwner = subscriptionMatch || t.linkedSubscriptionId || t.linkedSubscriptionDate;
            const ordinaryPayment = ordinaryMatches.length > 0 && (
                !!t.linkedDebtId || (!hasSubscriptionOwner && !confirmedInstallment)
            );
            if (ordinaryPayment) {
                if (actualPaymentIds.has(t.id)) return;
                actualPaymentIds.add(t.id);
                // An ambiguous legacy payment is visible without crediting either debt.
                if (ordinaryMatches.length === 1) {
                    const debtId = ordinaryMatches[0].id;
                    const payments = paymentsByDebt.get(debtId) ?? [];
                    payments.push(t);
                    paymentsByDebt.set(debtId, payments);
                }
            } else if (providers.some(debt => isDebtPayment(debt, t)) ||
                (confirmedInstallment && ordinaryMatches.some(debt => debt.balance > 0))) {
                // Keep the existing suppression for provider and installment payments.
                return;
            }

            let eventType: CalendarEvent['eventType'] = 'transaction';
            if (ordinaryPayment) eventType = 'debt-payment';
            else if (linkedDebt?.type === 'bnpl') eventType = 'bnpl';
            else if (linkedDebt || (!t.linkedDebtId && t.isRecurring)) eventType = 'bill';

            const current = map.get(day) || [];
            current.push({
                id: t.id,
                description: t.description,
                amount: t.amount,
                category: t.category,
                type: t.type,
                isRecurring: t.isRecurring || false,
                eventType,
                isPaid: true,
                date: t.date
            });
            map.set(day, current);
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

        // 4. Add dated ordinary dues. BNPL providers are represented by their installments.
        ordinaryDebts.forEach(d => {
            if (d.balance <= 0) return;

            for (const occurrence of debtOccurrenceStatus(d, paymentsByDebt.get(d.id) ?? [], monthKey, todayKey)) {
                if (!occurrence.date) continue;
                const day = Number(occurrence.date.slice(-2));
                const current = map.get(day) || [];
                const amount = occurrence.isPaid ? occurrence.amount :
                    Math.round((occurrence.amount - occurrence.paidAmount) * 100) / 100;
                current.push({
                    id: `debt-${d.id}-${occurrence.key}`,
                    description: `${d.name} ${occurrence.targetOnly ? 'Monthly Target' : 'Payment'}`,
                    amount, category: 'Debt', type: 'expense', isRecurring: true,
                    eventType: 'bill', isDebtDue: true,
                    isPaid: occurrence.isPaid, paidOnDate: occurrence.paidOnDate, date: occurrence.date
                });
                map.set(day, current);
            }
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
    }, [transactions, subscriptions, debts, budgets, bnplPlans, currentMonth, currentYear, daysInMonth, monthKey, todayKey]);

    // Calculate Totals using Source Data (Deduplicated)
    const monthlyStats = useMemo(() => {
        let totalExpected = 0;
        let totalPaid = 0;
        const breakdown: ObligationItem[] = [];
        const bills: BudgetBill[] = [];

        subscriptions.forEach(s => {
            subscriptionPaymentStatus(s, transactions, currentYear, currentMonth, subscriptions).forEach(match => {
                const amount = subscriptionCostOn(s, match.projectedDate);
                totalExpected += amount;
                totalPaid += match.paidAmount;
                bills.push({ categories: [s.name, s.category], amount, paid: match.paidAmount, payments: match.payments });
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
            bills.push({
                categories: [d.name, 'Debt Repayment', 'Debt'],
                amount: occurrences.reduce((sum, occurrence) => sum + occurrence.amount, 0),
                paid: occurrences.reduce((sum, occurrence) => sum + occurrence.paidAmount, 0),
                payments: transactions.filter(row => isDebtPayment(d, row)),
            });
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
                    bills.push({
                        categories: [providerName, 'Debt Repayment', 'Debt'], amount: inst.amount, paid: isPaid ? inst.amount : 0,
                        payments: transactions.filter(row => row.type === 'expense' && row.linkedPlanId === plan.id && row.linkedInstallmentId === inst.id),
                    });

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

        // 4. Budgets: only what is not already a bill above (BL-O245).
        budgetsBesideBills(budgets.filter(b => b.limit > 0), bills, monthKey).forEach(({ budget, hasBills, amount, paid }) => {
            totalExpected += amount;
            totalPaid += paid;
            breakdown.push({
                id: budget.id || `budget-${budget.category}`,
                name: `${budget.category} Budget${hasBills ? ' (without its bills)' : ''}`,
                amount,
                paidAmount: paid,
                type: 'budget',
                isPaid: paid >= amount,
                dueDate: undefined,
                category: budget.category
            });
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
