import { describe, it, expect } from 'vitest';
import { cashAvailability, type CashAvailabilityInput } from '../cashAvailability';

const input = (patch: Partial<CashAvailabilityInput> = {}): CashAvailabilityInput => ({
    accounts: [{ id: 'cash', name: 'Cash', type: 'checking', balance: 1000 }], debts: [], subscriptions: [], goals: [], transactions: [], bnplPlans: [], today: new Date(2026, 8, 14), ...patch
});

describe('cash availability', () => {
    it('does not let a purchase charged to a card raise Safe-to-Spend (B5, BL-O139)', () => {
        // Card owes 2000, minimum 25, so 25 of the 1000 cash is reserved. A $30
        // fee charged to the card (the row Add Expense writes) grows the debt and
        // pays nothing, so the reservation must stay.
        const amex = { id: 'amex', name: 'Amex', type: 'credit_card' as const, balance: 2000, minPayment: 25, rate: 20 };
        const fee = { id: 'fee', type: 'expense' as const, amount: 30, category: 'General', description: 'Amex annual fee', date: '2026-09-10', sourceDebtId: 'amex' };
        expect(cashAvailability(input({ debts: [amex] })).available).toBe(975);
        expect(cashAvailability(input({ debts: [{ ...amex, balance: 2030 }], transactions: [fee] }))).toMatchObject({ unpaidDebts: 25, available: 975 });
    });
    it('reserves earmarked goals once, includes bank savings and excludes card credit/investments', () => {
        const result = cashAvailability(input({ accounts: [
            { id: 'a', name: 'Checking', type: 'checking', balance: 800 }, { id: 'b', name: 'Savings', type: 'savings', balance: 200 },
            { id: 'c', name: 'Credit', type: 'credit_card', balance: 50 }, { id: 'd', name: 'Investment', type: 'investment', balance: 5000 }
        ], goals: [{ id: 'goal', name: 'Reserved', type: 'short-term', targetAmount: 500, savedAmount: 300, monthlyContribution: 50 }] }));
        expect(result).toMatchObject({ cash: 1000, reservedGoals: 300, available: 700 });
    });
    it('counts actual weekly occurrences and excludes cancelled bills', () => {
        const result = cashAvailability(input({ subscriptions: [
            { id: 'weekly', name: 'Weekly bill', cost: 10, frequency: 'Weekly', renewalDate: '2026-09-01' },
            { id: 'cancelled', name: 'Cancelled bill', cost: 50, renewalDate: '2026-09-02', endDate: '2026-09-01' }
        ] as any, transactions: [{ id: 'paid', type: 'expense', amount: 10, category: 'Bills', description: 'Weekly bill', date: '2026-09-01', linkedSubscriptionDate: '2026-09-01' }] }));
        expect(result.unpaidBills).toBe(40);
        expect(result.available).toBe(960);
    });
    it('reserves only pending BNPL including arrears and never adds the provider minimum twice', () => {
        const result = cashAvailability(input({ debts: [{ id: 'provider', name: 'Provider', type: 'bnpl', balance: 100, minPayment: 40, rate: 0 }], bnplPlans: [{
            id: 'plan', debtId: 'provider', merchant: 'Purchase', totalAmount: 200, remainingBalance: 100, status: 'active', startDate: '2026-08-01', frequency: 'monthly', installments: [
                { id: 'old', amount: 40, status: 'pending', dueDate: '2026-08-01' }, { id: 'paid', amount: 100, status: 'paid', dueDate: '2026-09-01' }, { id: 'future', amount: 60, status: 'pending', dueDate: '2026-10-01' }
            ] }] }));
        expect(result.unpaidDebts).toBe(40);
        expect(result.available).toBe(960);
    });
    it('sums explicit partial payments for the same bill instead of reserving one again', () => {
        const result = cashAvailability(input({ subscriptions: [{ id: 'bill', name: 'Monthly bill', cost: 100, frequency: 'Monthly', renewalDate: '2026-09-01' }] as any,
            transactions: ['a', 'b'].map(id => ({ id, type: 'expense', amount: 50, category: 'Bills', description: 'Monthly bill', date: '2026-09-02', linkedSubscriptionDate: '2026-09-01' })) }));
        expect(result.unpaidBills).toBe(0);
    });
    it('shows a signed shortfall without counting already-spent excess again', () => {
        const result = cashAvailability(input({ accounts: [{ id: 'cash', name: 'Cash', type: 'checking', balance: 25 }], goals: [{ id: 'g', name: 'Goal', targetAmount: 100, savedAmount: 50, type: 'short-term' }], debts: [{ id: 'loan', name: 'Loan', balance: 400, minPayment: 150, rate: 0, type: 'loan' }], transactions: [{ id: 'payment', linkedDebtId: 'loan', amount: 175, type: 'expense', category: 'Debt', description: 'Payment', date: '2026-09-10' }] }));
        expect(result).toMatchObject({ available: -25, unpaidDebts: 0 });
    });
});
