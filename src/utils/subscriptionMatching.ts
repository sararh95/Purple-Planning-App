import { Subscription, Transaction } from '../types';
import { subscriptionOccurrences, subscriptionCostOn } from './subscriptionUtils';
import { formatLocalDateString, parseLocalDate } from './dateUtils';

type MatchableSubscription = { id?: string; name: string; cost: number; scheduleHistory?: Subscription['scheduleHistory'] };
export interface SubscriptionMatch {
    projectedDate: string;
    isPaid: boolean;
    paidAmount: number;
    remaining: number;
    matchedPayment?: Transaction;
    payments: Transaction[];
}
export const CANDIDATE_AMOUNT_TOLERANCE = 10;
const cents = (amount: number) => Math.round(amount * 100);

/** Stable links win. Legacy names are usable only when one subscription matches. */
export function subscriptionOwnsPayment(subscription: MatchableSubscription, payment: Transaction, all: readonly MatchableSubscription[]) {
    if (payment.type !== 'expense' || payment.linkedDebtId || payment.linkedPlanId) return false;
    if (payment.linkedSubscriptionId) return payment.linkedSubscriptionId === subscription.id;
    const matches = all.filter(s => s.name.trim() && payment.description.toLowerCase().includes(s.name.trim().toLowerCase()));
    return matches.length === 1 && (subscription.id ? matches[0].id === subscription.id : matches[0] === subscription);
}

export function matchSubscriptionPayments(subscription: MatchableSubscription, projectedDates: string[], linkedExpenses: Transaction[], windowExpenses: Transaction[], all: readonly MatchableSubscription[] = [subscription]): SubscriptionMatch[] {
    const explicit = linkedExpenses.filter(t => t.linkedSubscriptionDate && subscriptionOwnsPayment(subscription, t, all));
    const candidates = windowExpenses.filter(t => !t.linkedSubscriptionDate && subscriptionOwnsPayment(subscription, t, all))
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const consumed = new Set<string>();
    return [...projectedDates].sort().map(projectedDate => {
        const cost = subscriptionCostOn(subscription, projectedDate);
        let payments = explicit.filter(t => t.linkedSubscriptionDate === projectedDate);
        if (!payments.length) {
            // A legacy payment may settle one occurrence in its own month only.
            const candidate = candidates.find(t => !consumed.has(t.id) && t.date.slice(0, 7) === projectedDate.slice(0, 7) && Math.abs(t.amount - cost) < CANDIDATE_AMOUNT_TOLERANCE);
            if (candidate) { consumed.add(candidate.id); payments = [candidate]; }
        }
        const paid = Math.min(cents(cost), Math.max(0, payments.reduce((sum, t) => sum + cents(t.amount), 0)));
        const remaining = Math.max(0, cents(cost) - paid);
        return { projectedDate, isPaid: remaining === 0, paidAmount: paid / 100, remaining: remaining / 100, matchedPayment: payments.at(-1), payments };
    });
}

/** Same category rule for the manual picker and auto-pay; callers select the bill's month. */
export function subscriptionPaymentCategory(sub: Pick<Subscription, 'name' | 'category'>, budgets: { category: string }[]) {
    return budgets.some(b => b.category.trim().toLowerCase() === sub.name.trim().toLowerCase()) ? sub.name : sub.category;
}

/** One schedule and payment rule for every monthly reader. Explicit links can be paid on any date. */
export function subscriptionPaymentStatus(sub: Subscription, transactions: Transaction[], year: number, month: number, all: Subscription[]) {
    return matchSubscriptionPayments(sub, subscriptionOccurrences(sub, year, month), transactions.filter(t => t.linkedSubscriptionDate), transactions.filter(t => !t.linkedSubscriptionDate), all);
}

export function upcomingSubscriptionBills(subscriptions: Subscription[], transactions: Transaction[], today: Date) {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 30);
    const endDate = formatLocalDateString(end);
    const todayDate = formatLocalDateString(today);
    return subscriptions.flatMap(sub => {
        const rows: (SubscriptionMatch & Subscription & { type: string; daysUntil: number })[] = [];
        for (let cursor = start; cursor <= end; cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1)) {
            for (const status of subscriptionPaymentStatus(sub, transactions, cursor.getFullYear(), cursor.getMonth(), subscriptions)) {
                if (status.isPaid || status.projectedDate > endDate) continue;
                const daysUntil = Math.round((parseLocalDate(status.projectedDate).getTime() - parseLocalDate(todayDate).getTime()) / 86400000);
                rows.push({ ...sub, ...status, id: `${sub.id}-${status.projectedDate}`, cost: status.remaining, type: 'sub', daysUntil });
            }
        }
        return rows;
    });
}
