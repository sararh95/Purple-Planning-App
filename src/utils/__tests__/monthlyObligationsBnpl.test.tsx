import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { cashAvailability } from '../cashAvailability';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import type { Account, BNPLInstallment, BNPLPlan, Debt, Transaction } from '../../types';

/**
 * H11, `BL-O185`: the Dashboard's Monthly Obligations card and the BNPL money
 * behind it (bug hunt J1, findings F2 and F3).
 *
 * F2. An installment from last month that is still unpaid vanished from the
 * card, while Safe-to-Spend kept holding it. DEBT_SPEC C3: overdue "counts
 * toward what is owed now, and never silently disappears at month end".
 * F3. Paying a plan's last installment made "Paid" go DOWN: the plan turned
 * `completed`, the Dashboard handed the card active plans only, and the plan's
 * earlier payments left with it.
 *
 * The made-up user is the J1 hunt's (docs/bug-hunt/hunts/J1-bnpl.md), as the
 * server leaves it after the five history payments, with "today" pinned to
 * 4 Nov 2026. The first block renders the real Dashboard with what the finance
 * context hands it: `allBNPLPlans` is the active-only list and
 * `bnplPlansIncludingHistory` every plan record (`FinanceContext.tsx:185`,
 * `:1978`). Safe-to-Spend is computed by the real `cashAvailability`, as the
 * context does, so the card is compared with the number it must agree with.
 */

const finance = vi.hoisted(() => ({
    transactions: [] as unknown[], goals: [], budgets: [], subscriptions: [], loanAllocations: [],
    accounts: [] as unknown[], debts: [] as unknown[], get spendingDebts() { return this.debts; },
    allBNPLPlans: [] as unknown[], bnplPlansIncludingHistory: [] as unknown[],
    cashAvailabilityBreakdown: { cash: 0, reservedGoals: 0, unpaidBills: 0, unpaidDebts: 0, available: 0 },
    loading: false,
    addAccount: async () => undefined, updateAccount: async () => undefined, deleteAccount: async () => undefined,
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings: { userName: 'QA' } }) }));
// The AI service starts Firebase on import. Nothing here needs it.
vi.mock('../../services/ai/cloudAIService', () => ({ fetchFinancialInsights: async () => [] }));
import DashboardScreen from '../../pages/Dashboard';

const TODAY = '2026-11-04';
const inst = (id: string, amount: number, dueDate: string, paidDate?: string): BNPLInstallment =>
    paidDate ? { id, amount, dueDate, status: 'paid', paidDate } : { id, amount, dueDate, status: 'pending' };
const plan = (debtId: string, id: string, merchant: string, installments: BNPLInstallment[]): BNPLPlan => {
    const total = installments.reduce((sum, row) => sum + row.amount, 0);
    const left = installments.filter(row => row.status === 'pending').reduce((sum, row) => sum + row.amount, 0);
    return { id, debtId, userId: 'qa', merchant, status: 'active', frequency: 'monthly', startDate: installments[0].dueDate,
        apr: 0, totalAmount: total, remainingBalance: left, installments };
};
const payment = (id: string, debtId: string, planId: string, installmentId: string, amount: number, date: string, account = 'checking'): Transaction => ({
    id, type: 'expense', amount, date, category: 'Debt', description: `Seeded payment: ${planId} ${installmentId}`,
    linkedDebtId: debtId, linkedPlanId: planId, linkedInstallmentId: installmentId, sourceAccountId: account,
} as Transaction);

/** S0: the seeded user after reload. Sofa's s2 (15 Oct) is still unpaid. */
function seededUser() {
    const accounts: Account[] = [
        { id: 'checking', name: 'QA Checking', type: 'checking', balance: 1855 } as Account,
        { id: 'savings', name: 'QA Savings', type: 'savings', balance: 475 } as Account,
    ];
    const debts: Debt[] = [
        { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 230, rate: 0, minPayment: 140, creditLimit: 1000, bnplPlans: [] } as Debt,
        { id: 'afterpay', name: 'QA Afterpay', type: 'bnpl', balance: 80, rate: 0, minPayment: 55, bnplPlans: [] } as Debt,
    ];
    const plans: BNPLPlan[] = [
        plan('klarna', 'sofa', 'QA Sofa', [inst('s1', 50, '2026-10-01', '2026-10-01'), inst('s2', 50, '2026-10-15'),
            inst('s3', 50, '2026-11-30'), inst('s4', 50, '2026-12-25')]),
        plan('klarna', 'phones', 'QA Headphones', [inst('h1', 40, '2026-11-01', '2026-11-01'), inst('h2', 40, '2026-11-30'),
            inst('h3', 40, '2026-12-10')]),
        plan('afterpay', 'boots', 'QA Boots', [inst('b1', 25, '2026-10-20', '2026-10-20'), inst('b2', 25, '2026-11-01', '2026-11-01'),
            inst('b3', 25, '2026-11-30'), inst('b4', 25, '2026-12-25')]),
        plan('afterpay', 'lamp', 'QA Lamp', [inst('l1', 30, '2026-11-01', '2026-11-01'), inst('l2', 30, '2026-11-30')]),
    ];
    const transactions: Transaction[] = [
        payment('seed-s1', 'klarna', 'sofa', 's1', 50, '2026-10-01'),
        payment('seed-h1', 'klarna', 'phones', 'h1', 40, '2026-11-01'),
        payment('seed-b1', 'afterpay', 'boots', 'b1', 25, '2026-10-20'),
        payment('seed-b2', 'afterpay', 'boots', 'b2', 25, '2026-11-01', 'savings'),
        payment('seed-l1', 'afterpay', 'lamp', 'l1', 30, '2026-11-01'),
    ];
    return { accounts, debts, plans, transactions };
}
type User = ReturnType<typeof seededUser>;
const planOf = (user: User, id: string) => user.plans.find(row => row.id === id)!;
const setAccount = (user: User, id: string, balance: number) => { user.accounts.find(row => row.id === id)!.balance = balance; };
const setDebt = (user: User, id: string, balance: number, minPayment: number) => Object.assign(user.debts.find(row => row.id === id)!, { balance, minPayment });

/** What the server leaves after paying one installment today from Checking (J1 trigger probe). */
function payToday(user: User, debtId: string, planId: string, installmentId: string) {
    const target = planOf(user, planId);
    const row = target.installments.find(item => item.id === installmentId)!;
    Object.assign(row, { status: 'paid', paidDate: TODAY });
    target.remainingBalance -= row.amount;
    if (target.installments.every(item => item.status === 'paid')) target.status = 'completed';
    user.transactions.push(payment(`pay-${installmentId}`, debtId, planId, installmentId, row.amount, TODAY));
}

/** Render the real Dashboard, and read Monthly Obligations and Safe-to-Spend as a person would. */
function dashboard(user: User) {
    finance.accounts = user.accounts;
    finance.debts = user.debts;
    finance.transactions = user.transactions;
    finance.allBNPLPlans = user.plans.filter(row => row.status === 'active');
    finance.bnplPlansIncludingHistory = user.plans;
    finance.cashAvailabilityBreakdown = cashAvailability({ accounts: user.accounts, debts: user.debts, subscriptions: [], goals: [],
        transactions: user.transactions, bnplPlans: user.plans, today: new Date() });
    const html = renderToStaticMarkup(<MemoryRouter><DashboardScreen /></MemoryRouter>);
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const card = text.match(/Monthly Obligations .*?Total Expected \$([\d,]+) Paid \$([\d,]+) .*?Remaining: \$([\d,]+)/);
    const held = text.match(/Unpaid debt payments (-?\$[\d,.]+)/);
    expect(card, 'Monthly Obligations card on the Dashboard').not.toBeNull();
    expect(held, 'Safe-to-Spend "Unpaid debt payments" line').not.toBeNull();
    const dollars = (value: string) => Number(value.replace(/,/g, ''));
    return {
        expected: dollars(card![1]), paid: dollars(card![2]), remaining: dollars(card![3]),
        safeToSpendHolds: held![1], html,
    };
}

describe('Dashboard Monthly Obligations with BNPL (H11, BL-O185)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 4, 12)); });
    afterEach(() => { vi.useRealTimers(); });

    it('F2: still counts last month\'s unpaid installment, and agrees with Safe-to-Spend', () => {
        const seen = dashboard(seededUser());
        // November's installments are 240, of which 95 paid. Sofa's $50 from
        // 15 Oct is still owed now: 290 expected, 195 left, the 195 Safe-to-Spend holds.
        expect(seen.safeToSpendHolds).toBe('-$195.00');
        expect({ expected: seen.expected, paid: seen.paid, remaining: seen.remaining }).toEqual({ expected: 290, paid: 95, remaining: 195 });
    });

    it('F2: paying the overdue installment this month raises Paid and keeps Total Expected', () => {
        const user = seededUser();
        payToday(user, 'klarna', 'sofa', 's2');
        setAccount(user, 'checking', 1805); setDebt(user, 'klarna', 180, 90);
        const seen = dashboard(user);
        expect(seen.safeToSpendHolds).toBe('-$145.00');
        expect({ expected: seen.expected, paid: seen.paid, remaining: seen.remaining }).toEqual({ expected: 290, paid: 145, remaining: 145 });
    });

    it('F3: paying a plan\'s last installment raises Paid by that amount, and keeps the plan on the calendar', () => {
        const before = dashboard(seededUser());
        const user = seededUser();
        payToday(user, 'afterpay', 'lamp', 'l2');
        setAccount(user, 'checking', 1825); setDebt(user, 'afterpay', 50, 25);
        expect(planOf(user, 'lamp').status).toBe('completed');
        const after = dashboard(user);
        // $30 more was paid this month. Nothing new became due, so Total Expected stays.
        expect(after.paid - before.paid, 'Paid after paying Lamp\'s last $30').toBe(30);
        expect(after.expected, 'Total Expected after paying Lamp\'s last $30').toBe(before.expected);
        expect(after.safeToSpendHolds).toBe('-$165.00');
        expect({ expected: after.expected, paid: after.paid, remaining: after.remaining }).toEqual({ expected: 290, paid: 125, remaining: 165 });
        // The calendar still shows both of Lamp's installments (1 Nov and 30 Nov).
        expect(after.html.split('QA Lamp (QA Afterpay)').length - 1, 'Lamp events on the November calendar').toBe(2);
    });

    it('a refunded plan stays off the card, as today (Sara has not ruled on it)', () => {
        const user = seededUser();
        const boots = planOf(user, 'boots');
        boots.status = 'refunded';
        boots.installments.forEach(row => { if (row.status === 'pending') row.status = 'cancelled'; });
        boots.remainingBalance = 0;
        setAccount(user, 'checking', 1905); setDebt(user, 'afterpay', 30, 30);
        const seen = dashboard(user);
        // Boots' $25 paid on 1 Nov is not counted: Paid is Headphones 40 + Lamp 30.
        // Owed now: Sofa 50 + 50, Headphones 40, Lamp 30 = 170, as Safe-to-Spend holds.
        expect(seen.safeToSpendHolds).toBe('-$170.00');
        expect({ expected: seen.expected, paid: seen.paid, remaining: seen.remaining }).toEqual({ expected: 240, paid: 70, remaining: 170 });
        expect(seen.html).not.toContain('QA Boots');
    });
});

/**
 * The overdue rule and the months around today, on the hook itself. Chosen:
 * an unpaid installment from an earlier month is added to the month that holds
 * TODAY, because that is when it is owed. It stays listed in its own month too,
 * which is history. It is never added to a future month, so the same $50 is
 * not repeated in every month ahead. A late installment paid this month counts
 * as paid in the month the money left.
 */
describe('useCalendarEvents: which month an overdue BNPL installment belongs to (H11, BL-O185)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 4, 12)); });
    afterEach(() => { vi.useRealTimers(); });

    function view(user: User, month: Date) {
        let result: ReturnType<typeof useCalendarEvents>;
        function Probe() {
            result = useCalendarEvents({ transactions: user.transactions, subscriptions: [], debts: user.debts, budgets: [],
                currentDate: month, bnplPlans: user.plans });
            return null;
        }
        renderToStaticMarkup(<Probe />);
        const { totalExpected, totalPaid, remaining, breakdown } = result!.monthlyStats;
        return { totals: { expected: totalExpected, paid: totalPaid, remaining }, ids: breakdown.map(row => row.id), events: result!.eventsByDay };
    }
    const s2 = 'bnpl/klarna/sofa/s2';

    it('the current month carries the unpaid 15 Oct installment, once', () => {
        const november = view(seededUser(), new Date(2026, 10, 4));
        expect(november.ids.filter(id => id === s2)).toHaveLength(1);
        expect(november.totals).toEqual({ expected: 290, paid: 95, remaining: 195 });
    });

    it('the month it was due still lists it as unpaid, and nothing from November leaks back', () => {
        const october = view(seededUser(), new Date(2026, 9, 1));
        expect(october.ids.filter(id => id === s2)).toHaveLength(1);
        expect(october.totals).toEqual({ expected: 125, paid: 75, remaining: 50 });
    });

    it('a future month does not repeat it', () => {
        const december = view(seededUser(), new Date(2026, 11, 1));
        expect(december.ids).not.toContain(s2);
        expect(december.totals).toEqual({ expected: 115, paid: 0, remaining: 115 });
    });

    it('once paid in November, it counts as paid in November and is gone from December', () => {
        const user = seededUser();
        payToday(user, 'klarna', 'sofa', 's2');
        expect(view(user, new Date(2026, 10, 4)).totals).toEqual({ expected: 290, paid: 145, remaining: 145 });
        expect(view(user, new Date(2026, 11, 1)).ids).not.toContain(s2);
    });

    it('the calendar keeps each installment on its own due date only', () => {
        const user = seededUser();
        payToday(user, 'afterpay', 'lamp', 'l2');
        const november = view(user, new Date(2026, 10, 4));
        const lamp = (day: number) => (november.events.get(day) || []).filter(event => event.description === 'QA Lamp (QA Afterpay)')
            .map(event => [event.amount, event.isPaid]);
        expect(lamp(1)).toEqual([[30, true]]);
        expect(lamp(30)).toEqual([[30, true]]);
        // The calendar has no day in November for 15 Oct, so the overdue carry is the card's alone.
        expect([...november.events.values()].flat().map(event => event.id)).not.toContain(s2);
    });
});
