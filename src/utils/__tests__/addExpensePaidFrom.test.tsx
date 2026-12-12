import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Account, Debt, Transaction } from '../../types';

/**
 * H2, `BL-O148`: on the Debt tab of Add Expense, Paid From offered the card
 * being paid. Saved, that row carries `linkedDebtId` and `sourceDebtId` for the
 * same card: the trigger charges the card the full amount and pays it down by
 * the principal, so its balance does not move, while `isDebtPayment` counts the
 * row as a payment and the card reads as paid.
 *
 * Static render, like `addExpenseDebtPicker.test.tsx`: no DOM library is
 * installed. A debt is selected on the first render only when editing a row
 * linked to it, so these render the editor. Clicking a debt, and the source it
 * clears, is proven in `tests/card-self-pay.spec.ts`.
 */
const finance = vi.hoisted(() => ({
    budgets: [], subscriptions: [], incomeSources: [], allBNPLPlans: [],
    accounts: [] as unknown[], debts: [] as unknown[], transactions: [] as unknown[],
    logIncome: async () => ({ ok: true }), addTransaction: async () => ({ ok: true }), payBNPLInstallment: async () => ({ ok: true }),
    refreshBudgetSpend: () => undefined, isMonthLocked: () => false
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
// The real shell portals into document.body. The form inside it is under test.
vi.mock('../../components/modals/Modal', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import { AddExpenseModal } from '../../components/AddExpenseModal';

const amex: Debt = { id: 'amex', name: 'Amex', type: 'credit_card', balance: 2000, minPayment: 25, rate: 20 };
const visa: Debt = { id: 'visa', name: 'Visa', type: 'credit_card', balance: 500, minPayment: 25, rate: 18 };
const cash: Account = { id: 'cash', name: 'Checking', type: 'checking', balance: 1000 };
// What the Debt tab writes for a $100 payment on Visa.
const payment: Transaction = { id: 'pay', date: '2026-08-10', amount: 100, principalAmount: 100, description: 'Payment for Visa', category: 'Visa', type: 'expense', isRecurring: false, linkedDebtId: 'visa' };

/** The Paid From select, as rendered. */
function paidFrom(transaction?: Transaction, allowedTabs: ('general' | 'debt')[] = ['general', 'debt']) {
    finance.debts = [amex, visa];
    finance.accounts = [cash];
    finance.transactions = transaction ? [transaction] : [];
    const html = renderToStaticMarkup(<AddExpenseModal onSave={() => undefined} onCancel={() => undefined} onUpdate={() => undefined} transaction={transaction} allowedTabs={allowedTabs} />);
    const select = html.split('<select').find(part => part.includes('No Account Linked'));
    expect(select).toBeTruthy();
    return select!.split('</select>')[0];
}
const option = (select: string, value: string) => select.match(new RegExp(`<option[^>]*value="${value}"[^>]*>`))?.[0];

describe('Add Expense Paid From: a card cannot pay itself (H2, BL-O148)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 15)); });
    afterEach(() => { vi.useRealTimers(); });

    it('does not offer the card being paid', () => {
        const select = paidFrom({ ...payment, sourceAccountId: 'cash' });
        expect(option(select, 'debt:visa')).toBeUndefined();
        expect(option(select, 'debt:amex')).toBeTruthy();
        expect(option(select, 'account:cash')).toContain('selected');
    });

    it('still offers a different card, and keeps it when it is the saved source', () => {
        const select = paidFrom({ ...payment, sourceDebtId: 'amex' });
        expect(option(select, 'debt:amex')).toContain('selected');
        expect(option(select, 'debt:visa')).toBeUndefined();
    });

    it('shows an existing row that already pays a card from itself as it was saved', () => {
        // Left as it is (card H2): no repair, and the form does not hide its source.
        const select = paidFrom({ ...payment, sourceDebtId: 'visa' });
        expect(option(select, 'debt:visa')).toContain('selected');
        expect(option(select, 'debt:amex')).toBeTruthy();
    });

    it('offers every card for a purchase on the Expense tab', () => {
        const select = paidFrom(undefined, ['general']);
        expect(option(select, 'debt:amex')).toBeTruthy();
        expect(option(select, 'debt:visa')).toBeTruthy();
    });
});
