import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import { dashboardBudgets } from '../dashboardData';
import type { BNPLPlan, Budget, Debt, Subscription, Transaction } from '../../types';

/** BL-O245: a bill that also has a budget counts one time on the Monthly Obligations card. */
const month = '2026-11';
type Data = { transactions?: Partial<Transaction>[]; subscriptions?: Partial<Subscription>[]; debts?: Partial<Debt>[]; budgets?: Partial<Budget>[]; plans?: unknown[] };
function card({ transactions = [], subscriptions = [], debts = [], budgets = [], plans = [] }: Data) {
    const rows = transactions.map((row, i) => ({ id: `t${i}`, type: 'expense', date: `${month}-03`, description: 'QA', ...row })) as Transaction[];
    let stats!: ReturnType<typeof useCalendarEvents>['monthlyStats'];
    const Probe = () => {
        stats = useCalendarEvents({
            transactions: rows, currentDate: new Date(2026, 10, 1), bnplPlans: plans as BNPLPlan[],
            subscriptions: subscriptions.map(s => ({ frequency: 'Monthly', status: 'active', renewalDate: `${month}-10`, startDate: '2026-01-10', ...s })) as Subscription[],
            debts: debts.map(d => ({ type: 'credit_card', balance: 5000, rate: 0, dueDate: 15, frequency: 'monthly', ...d })) as Debt[],
            budgets: dashboardBudgets(budgets.map(b => ({ id: `b-${b.category}`, month, ...b })), rows, month, month),
        }).monthlyStats;
        return null;
    };
    renderToStaticMarkup(<Probe />);
    return { total: [stats.totalExpected, stats.totalPaid, stats.remaining], budgets: stats.breakdown.filter(row => row.type === 'budget').map(row => [row.name, row.amount, row.paidAmount, row.isPaid]) };
}
const netflix = { id: 'netflix', name: 'Netflix', cost: 15, category: 'Fun' };
const paidNetflix = { amount: 15, linkedSubscriptionId: 'netflix', linkedSubscriptionDate: `${month}-10` };

describe('a bill that also has a budget (BL-O245)', () => {
    it('counts an imported subscription once', () => {
        expect(card({ subscriptions: [netflix], budgets: [{ category: 'Netflix', limit: 15 }] })).toEqual({ total: [15, 0, 15], budgets: [] });
        expect(card({ subscriptions: [netflix], budgets: [{ category: 'Netflix', limit: 15 }], transactions: [{ ...paidNetflix, category: 'Netflix' }] })).toEqual({ total: [15, 15, 0], budgets: [] });
    });
    it('adds only the rest of a larger budget, for two bills too', () => {
        expect(card({ subscriptions: [netflix, { id: 'music', name: 'Music', cost: 10, category: ' fun ' }], budgets: [{ category: 'Fun', limit: 100 }],
            transactions: [{ ...paidNetflix, category: 'Fun' }, { amount: 20, category: 'Fun' }] }))
            .toEqual({ total: [100, 35, 65], budgets: [['Fun Budget (without its bills)', 75, 20, false]] });
    });
    it('keeps the full bill when it is larger than its budget', () => {
        expect(card({ subscriptions: [{ ...netflix, cost: 20 }], budgets: [{ category: 'Netflix', limit: 15 }] })).toEqual({ total: [20, 0, 20], budgets: [] });
    });
    it('prefers the budget with the name of the bill', () => {
        expect(card({ subscriptions: [netflix], budgets: [{ category: 'Netflix', limit: 15 }, { category: 'Fun', limit: 100 }] }))
            .toEqual({ total: [115, 0, 115], budgets: [['Fun Budget', 100, 0, false]] });
    });
    it('counts a payment with its bill, also when it was booked in another budget', () => {
        expect(card({ subscriptions: [netflix], budgets: [{ category: 'Netflix', limit: 15 }, { category: 'Fun', limit: 100 }], transactions: [{ ...paidNetflix, category: 'Fun' }] }))
            .toEqual({ total: [115, 15, 100], budgets: [['Fun Budget', 100, 0, false]] });
    });
    it('does not take a payment of another month off this month', () => {
        expect(card({ subscriptions: [netflix], budgets: [{ category: 'Fun', limit: 100 }],
            transactions: [{ ...paidNetflix, category: 'Fun', date: '2026-10-30' }, { amount: 30, category: 'Fun' }] }))
            .toEqual({ total: [100, 45, 55], budgets: [['Fun Budget (without its bills)', 85, 30, false]] });
    });
    it('puts debts in a budget with their name, or in the debt budget, and counts money above the minimum', () => {
        const debts = [{ id: 'visa', name: 'Visa', minPayment: 100 }, { id: 'car', name: 'Car', type: 'loan' as const, minPayment: 50 }];
        expect(card({ debts, budgets: [{ category: 'Visa', limit: 150 }, { category: 'Debt', limit: 200 }], transactions: [{ amount: 90, principalAmount: 90, category: 'Debt', linkedDebtId: 'car' }] }))
            .toEqual({ total: [350, 90, 260], budgets: [['Debt Budget (without its bills)', 150, 40, false], ['Visa Budget (without its bills)', 50, 0, false]] });
    });
    it('does not name bills in a budget when the only debt is paid off', () => {
        expect(card({ debts: [{ id: 'visa', name: 'Visa', minPayment: 100, balance: 0 }], budgets: [{ category: 'Debt', limit: 200 }] }).budgets.map(row => row[0])).toEqual(['Debt Budget']);
    });
    it('counts an old card payment without a link once', () => {
        expect(card({ debts: [{ id: 'visa', name: 'Visa', minPayment: 100 }], budgets: [{ category: 'Visa', limit: 300 }], transactions: [{ amount: 100, category: 'Visa', description: 'Visa payment' }] }))
            .toEqual({ total: [300, 100, 200], budgets: [['Visa Budget (without its bills)', 200, 0, false]] });
    });
    it('takes one old payment off the budget once, also when two debts match its text', () => {
        const result = card({ debts: [{ id: 'visa', name: 'Visa', minPayment: 100 }, { id: 'gold', name: 'Visa Gold', minPayment: 100 }], budgets: [{ category: 'Debt', limit: 300 }],
            transactions: [{ amount: 100, category: 'Debt', description: 'Visa Gold payment' }, { amount: 40, category: 'Debt', description: 'QA other' }] });
        expect(result.budgets).toEqual([['Debt Budget (without its bills)', 100, 40, false]]);
    });
    it('keeps the money above the bill when its payments are in two budgets', () => {
        const pay = { amount: 80, principalAmount: 80, linkedDebtId: 'visa' };
        expect(card({ debts: [{ id: 'visa', name: 'Visa', minPayment: 100 }], budgets: [{ category: 'Visa', limit: 300 }, { category: 'Debt', limit: 300 }],
            transactions: [{ ...pay, category: 'Debt', date: `${month}-09` }, { ...pay, category: 'Visa' }] }))
            .toEqual({ total: [600, 160, 440], budgets: [['Debt Budget', 300, 60, false], ['Visa Budget (without its bills)', 200, 0, false]] });
    });
    it('counts a pay later installment inside the debt budget once', () => {
        const plan = { id: 'plan', debtId: 'later', merchant: 'Shop', status: 'active', installments: [{ id: 'i1', amount: 25, dueDate: `${month}-12`, status: 'paid', paidDate: `${month}-03` }] };
        expect(card({ debts: [{ id: 'later', name: 'Later', type: 'bnpl', balance: 0, minPayment: 0 }], plans: [plan], budgets: [{ category: 'Debt', limit: 60 }],
            transactions: [{ amount: 25, category: 'Debt', linkedDebtId: 'later', linkedPlanId: 'plan', linkedInstallmentId: 'i1' }] }))
            .toEqual({ total: [60, 25, 35], budgets: [['Debt Budget (without its bills)', 35, 0, false]] });
    });
    it('leaves a budget with no bills as it was, and never shows less than nothing paid', () => {
        expect(card({ budgets: [{ category: 'Food', limit: 100 }], transactions: [{ amount: 120, category: 'Food' }] })).toEqual({ total: [100, 100, 0], budgets: [['Food Budget', 100, 100, true]] });
        expect(card({ budgets: [{ category: 'Food', limit: 100 }], transactions: [{ amount: 30, category: 'Food', type: 'income' }] })).toEqual({ total: [100, 0, 100], budgets: [['Food Budget', 100, 0, false]] });
    });
});
