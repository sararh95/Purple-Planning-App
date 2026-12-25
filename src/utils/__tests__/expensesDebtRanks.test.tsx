import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Debt } from '../../types';

const finance = vi.hoisted(() => ({
    transactions: [], budgets: [], accounts: [], allBNPLPlans: [], subscriptions: [], incomeSources: [],
    debts: [] as Debt[], get spendingDebts() { return this.debts; }, debtStrategy: 'avalanche', setDebtStrategy: () => undefined,
    addExpense: async () => ({ ok: true }), updateTransaction: async () => ({ ok: true }),
    deleteTransaction: async () => true, projectedSafeToSpend: 0,
    deleteDebt: async () => undefined, updateDebt: async () => undefined, isMonthLocked: () => false,
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
// This import starts Firebase; the page's debt lists need no AI calls.
vi.mock('../../services/ai/cloudAIService', () => ({ suggestCategories: async () => [] }));
import ExpensesScreen from '../../pages/Expenses';
import DebtCard from '../../components/DebtCard';

const debt = (fields: Partial<Debt>): Debt => ({
    id: 'store', name: 'Store Card', type: 'credit_card', balance: -56.25, rate: 26.99,
    minPayment: 25, ...fields,
});
const render = (debts: Debt[]) => {
    finance.debts = debts;
    return renderToStaticMarkup(<MemoryRouter><ExpensesScreen /></MemoryRouter>);
};
// Read each real DebtCard's visible number beside its name, including cards with no badge.
const ranks = (html: string) => [...html.matchAll(
    /(?:<div class="size-8 rounded-full bg-primary\/10[^"]*">(\d+)<\/div>)?<div><h4[^>]*>([^<]+)/g
)].map(match => [match[2], match[1] ? Number(match[1]) : null]);

describe('H16 BL-O189: Expenses debt ranks', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 5, 12)); });
    afterEach(() => vi.useRealTimers());

    describe.each(['avalanche', 'snowball', 'hybrid'] as const)('%s', strategy => {
        beforeEach(() => { finance.debtStrategy = strategy; });

        it('gives Visa badge 1 and keeps Store Card credit and zero cards visible without badges', () => {
            const html = render([
                debt({}), debt({ id: 'visa', name: 'Visa', balance: 640, rate: 22.99 }),
                debt({ id: 'zero', name: 'Zero Card', balance: 0, rate: 30 }),
            ]);
            expect(ranks(html)).toEqual([['Visa', 1], ['Store Card', null], ['Zero Card', null]]);
            expect(html).toContain('$56.25 credit');
            expect(html).toContain('$640');
        });

        it('numbers cards and other debts separately without gaps from another list', () => {
            expect(ranks(render([
                debt({}), debt({ id: 'visa', name: 'Visa', balance: 640, rate: 22.99 }),
                debt({ id: 'car', name: 'Car Loan', type: 'loan', balance: 100, rate: 40 }),
                debt({ id: 'mortgage', name: 'Mortgage', type: 'mortgage', balance: 900, rate: 2 }),
                debt({ id: 'paid-loan', name: 'Paid Loan', type: 'loan', balance: 0 }),
                debt({ id: 'credit-loan', name: 'Credit Loan', type: 'loan', balance: -10 }),
                debt({ id: 'second', name: 'Second Card', balance: 800, rate: 3 }),
            ]))).toEqual([
                ['Visa', 1], ['Second Card', 2], ['Store Card', null],
                ['Car Loan', 1], ['Mortgage', 2], ['Paid Loan', null], ['Credit Loan', null],
            ]);
        });

        it('shows no number badges when nothing is owed', () => {
            expect(ranks(render([debt({}), debt({ id: 'zero', name: 'Zero Card', balance: 0 })])))
                .toEqual([['Store Card', null], ['Zero Card', null]]);
        });

        it('does not crash on a missing balance or rate and leaves unknown balances unranked', () => {
            const html = render([
                debt({ id: 'unknown', name: 'Unknown Balance', balance: undefined }),
                debt({ id: 'no-rate', name: 'Unknown APR', balance: 640, rate: undefined }),
            ]);
            expect(ranks(html)).toEqual([['Unknown APR', 1], ['Unknown Balance', null]]);
            expect(html).toContain('Balance unavailable');
        });

        it.each([0, -56.25])('hides a supplied badge for a balance of %s', balance => {
            const html = renderToStaticMarkup(<DebtCard debt={debt({ balance })} order={1} strategy={strategy} />);
            expect(ranks(html)).toEqual([['Store Card', null]]);
        });
    });
});
