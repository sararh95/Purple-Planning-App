import type { Account, BNPLPlan, Debt, Goal, Subscription, Transaction } from '../types';
import { formatLocalDateString, monthKeyOf } from './dateUtils';
import { paymentStatusFor } from './paymentStatus';
import { subscriptionPaymentStatus } from './subscriptionMatching';

export interface CashAvailabilityInput {
    accounts: Account[];
    debts: Debt[];
    subscriptions: Subscription[];
    goals: Goal[];
    transactions: Transaction[];
    bnplPlans: BNPLPlan[];
    today: Date;
}
const cents = (value: number) => Math.round(value * 100);

/** Cash already includes recorded spending. Reserve only what remains unpaid. */
export function cashAvailability({ accounts, debts, subscriptions, goals, transactions, bnplPlans, today }: CashAvailabilityInput) {
    const month = monthKeyOf(today);
    const monthEnd = formatLocalDateString(new Date(today.getFullYear(), today.getMonth() + 1, 0));
    const cash = accounts.filter(account => account.type === 'checking' || account.type === 'savings')
        .reduce((sum, account) => sum + cents(account.balance), 0);
    const reservedGoals = goals.reduce((sum, goal) => sum + cents(Math.max(0, goal.savedAmount)), 0);
    const unpaidBills = subscriptions.reduce((sum, subscription) => sum + subscriptionPaymentStatus(subscription, transactions, today.getFullYear(), today.getMonth(), subscriptions)
        .reduce((total, match) => total + cents(match.remaining), 0), 0);
    const unpaidDebts = debts.reduce((sum, debt) => {
        if (debt.type === 'bnpl') {
            const currentPlans = bnplPlans.filter(plan => plan.debtId === debt.id);
            const plans = currentPlans.length ? currentPlans : debt.bnplPlans || [];
            // No plans: the provider's own minimum, capped at what it owes, as Budget and Upcoming Bills do (BL-O186).
            if (!plans.length) return sum + (debt.balance > 0 ? cents(Math.min(debt.minPayment || 0, debt.balance)) : 0);
            return sum + plans.filter(plan => plan.status === 'active').reduce((total, plan) => total + plan.installments
                .filter(row => row.status === 'pending' && row.dueDate <= monthEnd)
                .reduce((owed, row) => owed + cents(row.amount), 0), 0);
        }
        if (debt.studentLoanDetails && ['in_school', 'grace'].includes(debt.studentLoanDetails.status)) return sum;
        return sum + cents(paymentStatusFor(debt, transactions, month, month).remaining);
    }, 0);
    return { cash: cash / 100, reservedGoals: reservedGoals / 100, unpaidBills: unpaidBills / 100,
        unpaidDebts: unpaidDebts / 100, available: (cash - reservedGoals - unpaidBills - unpaidDebts) / 100 };
}
