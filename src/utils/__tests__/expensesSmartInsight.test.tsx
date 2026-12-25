import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { Debt } from '../../types';

/**
 * H1, `BL-O147`: the Smart Insight card on Expenses names ONE debt, but printed
 * the interest per day of ALL debts, and called a whole month of that interest
 * the saving from an extra $100. Seen Nov 4 on a mock card with $2,005 at 20%:
 * "save you $32.96". The true saving is 100 * 20% / 12 = $1.67.
 *
 * This renders the real Expenses page with the debts the context hands it, and
 * reads the sentence a person sees.
 */
const finance = vi.hoisted(() => ({
    transactions: [], budgets: [], accounts: [], allBNPLPlans: [], subscriptions: [], incomeSources: [],
    debts: [] as unknown[], get spendingDebts() { return this.debts; },
    debtStrategy: 'avalanche', setDebtStrategy: () => undefined,
    addExpense: async () => ({ ok: true }), updateTransaction: async () => ({ ok: true }), deleteTransaction: async () => true,
    projectedSafeToSpend: 0, deleteDebt: async () => undefined, updateDebt: async () => undefined,
    isMonthLocked: () => false,
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
// The AI service starts Firebase on import. The insight under test needs neither.
vi.mock('../../services/ai/cloudAIService', () => ({ suggestCategories: async () => [] }));
import ExpensesScreen from '../../pages/Expenses';

const card: Debt = { id: 'visa', name: 'Mock Visa', type: 'credit_card', balance: 2005, rate: 20, minPayment: 40 };
const carLoan: Debt = { id: 'car', name: 'Mock Car Loan', type: 'loan', balance: 8000, rate: 6, minPayment: 250 };

// The app mounts every page inside a router (HashRouter in App.tsx).
function renderExpenses(debts: Debt[]): string {
    finance.debts = debts;
    return renderToStaticMarkup(<MemoryRouter><ExpensesScreen /></MemoryRouter>);
}

function smartInsight(debts: Debt[]): string {
    const text = renderExpenses(debts).replace(/<[^>]+>/g, '');
    const start = text.indexOf('Your debt interest on the');
    expect(start).toBeGreaterThan(-1);
    return text.slice(start, text.indexOf('this month.', start) + 'this month.'.length);
}

describe('Expenses Smart Insight (H1, BL-O147)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 4, 12)); });
    afterEach(() => { vi.useRealTimers(); });

    it('says an extra $100 on a $2,005 card at 20% saves $1.67 this month', () => {
        const sentence = smartInsight([card]);
        expect(sentence).toContain('Mock Visa card is accruing at $1.10/day');
        expect(sentence).toContain('could save you $1.67 in interest this month');
        expect(sentence).not.toContain('$32.96');
    });

    it('states the interest per day of the card it names, not of all debts', () => {
        const sentence = smartInsight([card, carLoan]);
        expect(sentence).toContain('Mock Visa card is accruing at $1.10/day');
        expect(sentence).toContain('could save you $1.67 in interest this month');
    });
});

/**
 * H5, `BL-O150`: three leftovers on the same card.
 * 1. "View Savings Opportunity" had no click handler, so it did nothing.
 * 2. The sentence always said "card", for a loan or a mortgage too.
 * 3. It named the highest-APR debt even when that debt owed nothing:
 *    "$0.00/day ... could save you $0.00".
 */
describe('Expenses Smart Insight leftovers (H5, BL-O150)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 4, 12)); });
    afterEach(() => { vi.useRealTimers(); });

    const paidOff: Debt = { id: 'store', name: 'Mock Store Card', type: 'credit_card', balance: 0, rate: 29.99, minPayment: 0 };

    it('View Savings Opportunity opens the Debt Manager, where the payoff simulator is', () => {
        const control = renderExpenses([card]).match(/<(a|button)\b([^>]*)>View Savings Opportunity<\/\1>/);
        expect(control).toBeTruthy();
        expect(control![1]).toBe('a');
        expect(control![2]).toContain('href="/debt"');
    });

    it.each([
        ['loan', 'Mock Auto', 'Mock Auto loan'],
        ['student_loan', 'Mock Servicer', 'Mock Servicer student loan'],
        ['mortgage', 'Mock Home', 'Mock Home mortgage'],
    ] as const)('calls a %s what it is, not a card', (type, name, phrase) => {
        const sentence = smartInsight([{ id: type, name, type, balance: 8000, rate: 6, minPayment: 250 }]);
        expect(sentence).toContain(`${phrase} is accruing at $1.32/day`);
        expect(sentence).not.toContain(`${name} card`);
    });

    it('names only a debt that owes money', () => {
        const sentence = smartInsight([paidOff, card]);
        expect(sentence).toContain('Mock Visa card is accruing at $1.10/day');
        expect(sentence).toContain('could save you $1.67 in interest this month');
        expect(sentence).not.toContain('Mock Store Card');
        expect(sentence).not.toContain('$0.00');
    });

    it('shows no card when no debt owes money', () => {
        const html = renderExpenses([paidOff, { ...carLoan, balance: 0 }]);
        expect(html).not.toContain('SMART INSIGHT');
        expect(html).not.toContain('View Savings Opportunity');
    });

    // The badge is the other use of findHighestAPRDebt on this page. H5 does not change it.
    it('leaves the High APR badge on the Debt total as it was', () => {
        expect(renderExpenses([paidOff, card])).toContain('title="Mock Store Card: 29.99% APR"');
    });
});
