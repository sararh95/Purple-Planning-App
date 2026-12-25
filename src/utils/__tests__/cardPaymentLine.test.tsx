import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Debt, Transaction } from '../../types';
import { spendingTotals } from '../spendingTotals';

const finance = vi.hoisted(() => ({
    transactions: [] as Transaction[], debts: [] as Debt[], get spendingDebts() { return this.debts; }, budgets: [], accounts: [],
    goals: [], subscriptions: [], allBNPLPlans: [], bnplPlansIncludingHistory: [], incomeSources: [],
    loanAllocations: [], monthlyClosures: [], loading: false,
    cashAvailabilityBreakdown: { available: 0, cash: 0, reservedGoals: 0, unpaidBills: 0, unpaidDebts: 0 },
    debtStrategy: 'avalanche', setDebtStrategy: () => undefined,
    addExpense: async () => ({ ok: true }), updateTransaction: async () => ({ ok: true }),
    deleteTransaction: async () => true, projectedSafeToSpend: 0,
    deleteDebt: async () => undefined, updateDebt: async () => undefined, isMonthLocked: () => false,
}));
const charts = vi.hoisted(() => ({
    cashFlow: [] as { monthKey: string; expenses: number; income: number; netSavings: number }[],
    pies: [] as { name: string; value: number }[][],
}));
vi.mock('recharts', async importOriginal => ({
    ...await importOriginal<typeof import('recharts')>(),
    // Observe data at the SVG renderer boundary; keep CashFlowChart's real calculation.
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => children,
    AreaChart: ({ data }: { data: typeof charts.cashFlow }) => { charts.cashFlow = data; return null; },
    PieChart: ({ children }: { children: React.ReactNode }) => children,
    Pie: ({ data }: { data: { name: string; value: number }[] }) => { charts.pies.push(data); return null; },
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
// External Firebase boundaries only; the screens, filters, sums and charts are real.
vi.mock('../../services/ai/cloudAIService', () => ({ suggestCategories: async () => [] }));
vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings: { userName: 'Mock' } }) }));
import ExpensesScreen from '../../pages/Expenses';
import DashboardScreen from '../../pages/Dashboard';
import AIHub from '../../pages/AIHub';

const debt = (type: Debt['type'] = 'credit_card'): Debt => ({
    id: 'debt', name: 'Mock Visa', type, balance: 1000, rate: 0, minPayment: 30,
});
const row = (fields: Partial<Transaction> = {}): Transaction => ({
    id: 'row', date: '2026-11-04', type: 'expense', amount: 30,
    category: 'Debt Repayment', description: 'Payment to Mock Visa', ...fields,
});
const render = (screen: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{screen}</MemoryRouter>);
const expenseTotal = (html: string) => html.match(/>Expenses<\/p>[\s\S]*?<h3[^>]*>\s*(\$[\d,.]+)/)?.[1];

describe('H3 BL-O152: real spending displays count each dollar once', () => {
    beforeEach(() => {
        vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 4, 12));
        finance.transactions = []; finance.debts = [];
    });
    afterEach(() => vi.useRealTimers());

    it.each([
        ['principal above the amount', 40, 100, 30],
        ['negative principal', -10, 130, 0],
    ])('bounds %s in spending totals', (_name, principalAmount, spending, debtPayments) => {
        expect(spendingTotals([
            row({ id: 'food', category: 'Food & Dining', amount: 100 }),
            row({ linkedDebtId: 'debt', principalAmount }),
        ], [debt()])).toEqual({ spending, debtPayments });
    });

    it.each([
        ['Expenses', () => <ExpensesScreen />, 40, [{ name: 'Food & Dining', value: 100 }]],
        ['Dashboard', () => <DashboardScreen />, 40, [{ name: 'Food & Dining', value: 100 }]],
        ['Expenses', () => <ExpensesScreen />, -10, [{ name: 'Food & Dining', value: 100 }, { name: 'Debt Repayment', value: 30 }]],
        ['Dashboard', () => <DashboardScreen />, -10, [{ name: 'Food & Dining', value: 100 }, { name: 'Debt Repayment', value: 30 }]],
    ])('%s breakdown bounds stored principal (case %#)', (_name, screen, principalAmount, expected) => {
        finance.debts = [debt()];
        finance.transactions = [
            row({ id: 'food', category: 'Food & Dining', amount: 100 }),
            row({ linkedDebtId: 'debt', principalAmount }),
        ];
        charts.pies = [];
        const html = render(screen());
        expect(charts.pies[0].map(({ name, value }) => ({ name, value }))).toEqual(expected);
        if (_name === 'Expenses') {
            expect(expenseTotal(html)).toBe(principalAmount === 40 ? '$100' : '$130');
            expect(html.match(/Debt payments<\/span><span[^>]*>([^<]+)<\/span>/)?.[1])
                .toBe(principalAmount === 40 ? '$30.00' : '$0.00');
        } else {
            expect(html).toMatch(principalAmount === 40
                ? /Expenses in period<\/p><h3[^>]*>\$100<\/h3>/
                : /Expenses in period<\/p><h3[^>]*>\$130<\/h3>/);
            expect(html).toMatch(principalAmount === 40
                ? /Debt payments<\/span><strong>\$30\.00<\/strong>/
                : /Debt payments<\/span><strong>\$0\.00<\/strong>/);
        }
    });

    // A broad exclusion of linked debts would fail every non-card case here.
    it.each([
        ['purchase charged to a card', row({ sourceDebtId: 'debt' }), debt(), '$30', '$0.00'],
        ['card principal payment', row({ linkedDebtId: 'debt' }), debt(), '$0', '$30.00'],
        ['card payment including $5 interest', row({ linkedDebtId: 'debt', principalAmount: 25 }), debt(), '$5', '$25.00'],
        ['card payment with zero principal', row({ linkedDebtId: 'debt', principalAmount: 0 }), debt(), '$30', '$0.00'],
        ['loan payment', row({ linkedDebtId: 'debt', principalAmount: 25 }), debt('loan'), '$30', '$0.00'],
        ['mortgage payment', row({ linkedDebtId: 'debt', principalAmount: 25 }), debt('mortgage'), '$30', '$0.00'],
        ['student loan payment', row({ linkedDebtId: 'debt', principalAmount: 25 }), debt('student_loan'), '$30', '$0.00'],
        ['BNPL payment', row({ linkedDebtId: 'debt', linkedPlanId: 'plan', principalAmount: 25 }), debt('bnpl'), '$30', '$0.00'],
        ['missing debt', row({ linkedDebtId: 'gone', principalAmount: 25 }), debt(), '$30', '$0.00'],
        ['old name guess without a link', row(), debt(), '$30', '$0.00'],
        ['link to a different debt beats the name', row({ linkedDebtId: 'other' }), debt(), '$30', '$0.00'],
    ])('%s: Expenses total and Debt payments line', (_name, transaction, obligation, spending, payment) => {
        finance.transactions = [transaction]; finance.debts = [obligation];
        const html = render(<ExpensesScreen />);
        expect(expenseTotal(html)).toBe(spending);
        expect(html.match(/Debt payments<\/span><span[^>]*>([^<]+)<\/span>/)?.[1]).toBe(payment);
    });

    it('compares spending with last month using the same card rule', () => {
        finance.debts = [debt()];
        finance.transactions = [
            row({ id: 'dinner', sourceDebtId: 'debt' }),
            row({ id: 'payment', linkedDebtId: 'debt', principalAmount: 25 }),
            row({ id: 'previous-purchase', date: '2026-10-04', amount: 60, sourceDebtId: 'debt' }),
            row({ id: 'previous-payment', date: '2026-10-04', amount: 65, principalAmount: 55, linkedDebtId: 'debt' }),
        ];
        // Current spending 30 + 5 = 35; previous 60 + 10 = 70: down 50%.
        const html = render(<ExpensesScreen />);
        expect(expenseTotal(html)).toBe('$35');
        expect(html).toContain('50%');
        expect(html).toContain('vs last month');
        const dashboard = render(<DashboardScreen />);
        expect(dashboard).toMatch(/50%[\s\S]*?Expenses in period<\/p><h3[^>]*>\$35<\/h3>/);
        expect(charts.cashFlow.find(point => point.monthKey === '2026-10')?.expenses).toBe(70);
        expect(charts.cashFlow.find(point => point.monthKey === '2026-11')?.expenses).toBe(35);
    });

    function mixedPayments() {
        finance.debts = [debt(), { ...debt('loan'), id: 'loan' }, { ...debt('bnpl'), id: 'bnpl' }];
        finance.transactions = [
            row({ id: 'dinner', sourceDebtId: 'debt', category: 'Food & Dining' }),
            row({ id: 'card-payment', linkedDebtId: 'debt', principalAmount: 25 }),
            row({ id: 'loan-payment', amount: 50, linkedDebtId: 'loan', principalAmount: 45 }),
            row({ id: 'bnpl-payment', amount: 20, linkedDebtId: 'bnpl' }),
            row({ id: 'income', type: 'income', amount: 200 }),
            row({ id: 'transfer', type: 'transfer', amount: 400 }),
        ];
    }

    // Spending 30 + 5 + 50 + 20 = 105; principal 25; savings 200 - 105 = 95.
    it('Expenses includes loan and BNPL in full alongside only card interest', () => {
        mixedPayments();
        const expenses = render(<ExpensesScreen />);
        expect(expenseTotal(expenses)).toBe('$105');
        expect(expenses).toMatch(/Debt payments<\/span><span[^>]*>\$25\.00<\/span>/);
    });

    it('Dashboard totals, savings, breakdown and cash flow use spending', () => {
        mixedPayments();
        const dashboard = render(<DashboardScreen />);
        expect(dashboard).toMatch(/Expenses in period<\/p><h3[^>]*>\$105<\/h3>/);
        expect(dashboard).toMatch(/Net Savings<\/p><h3[^>]*>\$95<\/h3>/);
        expect(dashboard).toMatch(/Debt payments<\/span><strong>\$25\.00<\/strong>/);
        expect(dashboard).toMatch(/Total<\/span><span[^>]*>\$105<\/span>/);
        expect(charts.cashFlow.find(point => point.monthKey === '2026-11')).toEqual({
            monthKey: '2026-11', month: 'Nov 2026', income: 200, expenses: 105, netSavings: 95,
        });
    });

    it('AI Hub savings rate uses spending', () => {
        mixedPayments();
        expect(render(<AIHub />)).toContain('48% of income saved this month');
    });

    it('displays ignore linked income/transfers, keep unknown debt types, and do not mutate rows', () => {
        const rows = Object.freeze([
            Object.freeze(row({ id: 'income', type: 'income', linkedDebtId: 'card', amount: 200 })),
            Object.freeze(row({ id: 'transfer', type: 'transfer', linkedDebtId: 'card', amount: 100 })),
            Object.freeze(row({ id: 'other', linkedDebtId: 'other', amount: 10 })),
            Object.freeze(row({ id: 'unknown', linkedDebtId: 'unknown', amount: 20 })),
            Object.freeze(row({ id: 'interest', linkedDebtId: 'card', amount: 0.30, principalAmount: 0.20 })),
        ]);
        const debts = Object.freeze([
            Object.freeze({ ...debt(), id: 'card', balance: -10 }),
            Object.freeze({ ...debt('other'), id: 'other' }),
            Object.freeze({ ...debt(), id: 'unknown', type: undefined }),
        ]);
        finance.transactions = [...rows]; finance.debts = [...debts];
        const dashboard = render(<DashboardScreen />);
        expect(dashboard).toMatch(/Expenses in period<\/p><h3[^>]*>\$30\.1<\/h3>/);
        expect(dashboard).toMatch(/Debt payments<\/span><strong>\$0\.20<\/strong>/);
        expect(expenseTotal(render(<ExpensesScreen />))).toBe('$30.1');
        expect(rows[4].amount).toBe(0.30);
        expect(rows[4].principalAmount).toBe(0.20);
    });
});
