import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debtOccurrenceStatus, paymentStatusFor } from '../paymentStatus';
import { cashAvailability } from '../cashAvailability';
import { upcomingDebtBills } from '../upcomingDebtBills';
import { budgetDebtAllocations } from '../budgetDebtAllocations';
import type { Account, BNPLPlan, Debt, Transaction } from '../../types';

/**
 * H13, `BL-O186`: the app asks only for what a debt owes (Sara, Nov 4).
 * Hunt J2 finding F1: `docs/bug-hunt/hunts/J2-cards.md`.
 *
 * The month's ask was `max(minimum, target)` with no cap at the balance. A card
 * owing $20 with a $25 minimum asked for $25; a card owing $220 with a $300
 * target asked for $300. Every screen that reads `paymentStatusFor` showed it:
 * Safe-to-Spend, the Pay Now and Pay Rest prefill, Upcoming Bills and the
 * Budget debt row.
 *
 * Made-up data from the hunt report. "Today" is fixed at 2026-11-05 so the
 * current month is November and October is a past month.
 */

const NOV = '2026-11';
const TODAY = new Date(2026, 10, 5, 12);

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(TODAY); });
afterEach(() => { vi.useRealTimers(); });

const checking: Account = { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2400 };
const savings: Account = { id: 'savings', name: 'Rainy Day Savings', type: 'savings', balance: 5000 };
const visa: Debt = { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 640, rate: 22.99, minPayment: 35, dueDate: 12, creditLimit: 3000 };
const store: Debt = { id: 'store', name: 'Store Card', type: 'credit_card', balance: 180, rate: 26.99, minPayment: 25, dueDate: 20, creditLimit: 800 };

/** The row the Pay Now dialog saves: full amount from Checking, principal to the card. */
const payment = (amount: number, principalAmount = amount): Transaction => ({
    id: `pay-${amount}`, type: 'expense', amount, principalAmount, linkedDebtId: 'store', sourceAccountId: 'checking',
    category: 'Debt Repayment', description: 'Payment to Store Card ', date: '2026-11-05'
});

const safeToSpend = (debts: Debt[], transactions: Transaction[] = [], accounts: Account[] = [checking, savings], bnplPlans: BNPLPlan[] = []) =>
    cashAvailability({ accounts, debts, subscriptions: [], goals: [], transactions, bnplPlans, today: TODAY });
const upcomingFor = (id: string, debts: Debt[], transactions: Transaction[] = [], today = TODAY, plans: BNPLPlan[] = []) =>
    upcomingDebtBills(debts, transactions, plans, today).filter(row => row.id.startsWith(`${id}-`)).map(row => ({ minPayment: row.minPayment, daysUntil: row.daysUntil }));
const budgetLimit = (id: string, debts: Debt[], transactions: Transaction[] = [], month = NOV, plans: BNPLPlan[] = []) =>
    budgetDebtAllocations(debts, transactions, plans, month, []).find(row => row.budget.id === id)?.budget;

describe('[F1a] a card that owes less than its minimum asks only for what it owes', () => {
    const owes20 = { ...store, balance: 20 };

    it('Pay Now offers the $20 owed, not the $25 minimum', () => {
        expect(paymentStatusFor(owes20, [], NOV)).toMatchObject({ state: 'unpaid', expected: 20, remaining: 20 });
    });
    it('Safe-to-Spend holds $35 + $20: $7,345.00', () => {
        expect(safeToSpend([visa, owes20])).toMatchObject({ cash: 7400, unpaidDebts: 55, available: 7345 });
    });
    it('Upcoming Bills lists $20', () => {
        expect(upcomingFor('store', [visa, owes20])).toEqual([{ minPayment: 20, daysUntil: 15 }]);
    });
    it('the Budget debt row limit is $20', () => {
        expect(budgetLimit('store', [visa, owes20])).toMatchObject({ limit: 20, spent: 0 });
    });
});

describe('[F1b] a target above the balance asks only for what the card owes, before and after a part payment', () => {
    const owes220 = { ...store, balance: 220, targetPayment: 300 };
    // After paying $100 from Checking the trigger has lowered both balances.
    const after = { ...owes220, balance: 120 };
    const paid = [payment(100)];
    const checkingAfter = { ...checking, balance: 2300 };

    it('Pay Now offers $220, not $300', () => {
        expect(paymentStatusFor(owes220, [], NOV)).toMatchObject({ state: 'unpaid', expected: 220, remaining: 220 });
    });
    it('Pay Rest after paying $100 offers the $120 still owed, not $200. The payment counts once', () => {
        // Capping at the balance alone would give 120 - 100 = 20: the $100 counted
        // twice, once in the lower balance and once as paid.
        expect(paymentStatusFor(after, paid, NOV)).toMatchObject({ state: 'partial', paid: 100, expected: 220, remaining: 120 });
    });
    it('Safe-to-Spend is $7,145.00 before and after the $100 payment', () => {
        expect(safeToSpend([visa, owes220]).available).toBe(7145);
        expect(safeToSpend([visa, after], paid, [checkingAfter, savings])).toMatchObject({ cash: 7300, unpaidDebts: 155, available: 7145 });
    });
    it('Upcoming Bills lists $220, then the $120 left', () => {
        expect(upcomingFor('store', [visa, owes220])).toEqual([{ minPayment: 220, daysUntil: 15 }]);
        expect(upcomingFor('store', [visa, after], paid)).toEqual([{ minPayment: 120, daysUntil: 15 }]);
    });
    it('the Budget debt row limit is $220, before and after', () => {
        expect(budgetLimit('store', [visa, owes220])).toMatchObject({ limit: 220, spent: 0 });
        expect(budgetLimit('store', [visa, after], paid)).toMatchObject({ limit: 220, spent: 100 });
    });
    it('an interest part does not lower the ask below what the card still owes', () => {
        // $100 paid, $20 of it interest: the card goes down by $80 only, to $140.
        expect(paymentStatusFor({ ...owes220, balance: 140 }, [payment(100, 80)], NOV)).toMatchObject({ state: 'partial', remaining: 140 });
    });
    it('a payment of everything owed settles the month', () => {
        expect(paymentStatusFor({ ...owes220, balance: 0 }, [payment(220)], NOV)).toMatchObject({ state: 'paid', expected: 220, remaining: 0 });
    });
});

describe('a month that is not the current one', () => {
    const owes20 = { ...store, balance: 20 };

    it('paying off in November does not settle October\'s partial payment', () => {
        const octoberPayments = [{ ...payment(10), date: '2026-10-05' }];
        const expected = { state: 'partial', paid: 10, expected: 25, remaining: 15 };
        expect(paymentStatusFor(owes20, octoberPayments, '2026-10')).toMatchObject(expected);
        expect(paymentStatusFor({ ...store, balance: 0 }, octoberPayments, '2026-10')).toMatchObject(expected);
    });

    it('a card in credit keeps October\'s plan and partial payment', () => {
        expect(paymentStatusFor({ ...store, balance: -10 }, [{ ...payment(10), date: '2026-10-05' }], '2026-10'))
            .toMatchObject({ state: 'partial', paid: 10, expected: 25, remaining: 15 });
    });

    it('a past month with no payments keeps the existing settled and positive-balance behavior', () => {
        for (const balance of [0, -10]) {
            expect(paymentStatusFor({ ...store, balance }, [], '2026-10'))
                .toMatchObject({ state: 'paid', paid: 0, expected: 0, remaining: 0 });
        }
        expect(paymentStatusFor(owes20, [], '2026-10'))
            .toMatchObject({ state: 'unpaid', paid: 0, expected: 25, remaining: 25 });
    });

    it('a past month keeps its own figures: today\'s balance does not change October', () => {
        // The app has no balance history. Today's $20 says nothing about what
        // October asked for, so October reads the plan, whatever the card owes now.
        for (const balance of [20, 180, 640]) {
            expect(paymentStatusFor({ ...store, balance }, [], '2026-10')).toMatchObject({ expected: 25, remaining: 25 });
            expect(budgetLimit('store', [{ ...store, balance }], [], '2026-10')).toMatchObject({ limit: 25 });
        }
    });
    it('a future month asks no more than the card owes today', () => {
        expect(paymentStatusFor(owes20, [], '2026-12')).toMatchObject({ expected: 20, remaining: 20 });
        expect(budgetLimit('store', [owes20], [], '2026-12')).toMatchObject({ limit: 20 });
    });
    it('Upcoming Bills spans two months and asks for the $20 once, not once per month', () => {
        // On Nov 25 the window runs to Dec 25: Nov 20 (overdue) and Dec 20.
        const late = new Date(2026, 10, 25, 12);
        vi.setSystemTime(late);
        expect(upcomingFor('store', [owes20], [], late)).toEqual([{ minPayment: 20, daysUntil: -5 }]);
        // A card that owes more than both months together still gets both.
        expect(upcomingFor('visa', [visa], [], late)).toEqual([{ minPayment: 35, daysUntil: -13 }, { minPayment: 35, daysUntil: 17 }]);
    });
});

describe('weekly and bi-weekly debts: the cap applies to the month\'s total', () => {
    it('a weekly loan owing $60 against five $25 weeks asks $60 across its rows', () => {
        // Mondays in November 2026: 2, 9, 16, 23, 30.
        const weekly: Debt = { id: 'weekly', name: 'Weekly loan', type: 'loan', balance: 60, rate: 0, minPayment: 25, frequency: 'weekly', startDate: '2026-11-02' };
        expect(paymentStatusFor(weekly, [], NOV)).toMatchObject({ expected: 60, remaining: 60 });
        expect(debtOccurrenceStatus(weekly, [], NOV).map(row => [row.date, row.amount])).toEqual([['2026-11-02', 25], ['2026-11-09', 25], ['2026-11-16', 10]]);
        expect(upcomingFor('weekly', [weekly]).map(row => row.minPayment)).toEqual([25, 25, 10]);
        expect(safeToSpend([weekly]).unpaidDebts).toBe(60);
    });
    it('a bi-weekly loan with a target caps the target top-up first', () => {
        // Nov 6 and Nov 20 at $50, plus a $200 top-up to reach the $300 target.
        const biweekly: Debt = { id: 'biweekly', name: 'Bi-weekly loan', type: 'loan', balance: 150, rate: 0, minPayment: 50, targetPayment: 300, frequency: 'bi-weekly', startDate: '2026-11-06' };
        expect(debtOccurrenceStatus(biweekly, [], NOV).map(row => [row.key, row.amount])).toEqual([['2026-11-06', 50], ['2026-11-20', 50], ['target', 50]]);
        expect(paymentStatusFor(biweekly, [], NOV).remaining).toBe(150);
    });
});

describe('the same rule for loans and mortgages, and what must not change', () => {
    it('a loan and a mortgage ask only for what they owe', () => {
        const loan: Debt = { id: 'loan', name: 'Car loan', type: 'loan', balance: 100, rate: 6, minPayment: 150, dueDate: 15 };
        const mortgage: Debt = { id: 'home', name: 'Home', type: 'mortgage', balance: 900, rate: 5, minPayment: 1200, dueDate: 1 };
        expect(safeToSpend([loan, mortgage]).unpaidDebts).toBe(1000);
        expect(paymentStatusFor(loan, [], NOV).remaining).toBe(100);
    });
    it('a card at 0 or in credit still asks for nothing', () => {
        for (const balance of [0, -56.25]) {
            expect(paymentStatusFor({ ...store, balance }, [], NOV)).toMatchObject({ state: 'paid', expected: 0, remaining: 0 });
            expect(safeToSpend([{ ...store, balance }]).unpaidDebts).toBe(0);
            expect(upcomingFor('store', [{ ...store, balance }])).toEqual([]);
        }
    });
    it('an overpayment into credit still reads "$225 over" against the $25 minimum', () => {
        // Hunt step 6: Store owed 193.75, paid 250, now 56.25 in credit.
        expect(paymentStatusFor({ ...store, balance: -56.25 }, [payment(250)], NOV)).toMatchObject({ state: 'overpaid', paid: 250, expected: 25, remaining: 0 });
    });
    it('a debt that owes more than its plan keeps the plan', () => {
        expect(safeToSpend([visa, store])).toMatchObject({ unpaidDebts: 60, available: 7340 });
        expect(paymentStatusFor({ ...store, targetPayment: 100 }, [payment(40)], NOV)).toMatchObject({ state: 'partial', expected: 100, remaining: 60 });
    });
    it('a BNPL provider with plans keeps its installment rules', () => {
        // The provider's own balance is below the installment. The plan decides.
        const provider: Debt = { id: 'klarna', name: 'Klarna', type: 'bnpl', balance: 20, rate: 0, minPayment: 25, dueDate: 20 };
        const plan = { id: 'plan', debtId: 'klarna', merchant: 'Desk', totalAmount: 160, remainingBalance: 80, status: 'active', startDate: '2026-10-20', frequency: 'monthly',
            installments: [{ id: 'i1', amount: 40, dueDate: '2026-11-20', status: 'pending' }, { id: 'i2', amount: 40, dueDate: '2026-12-20', status: 'pending' }] } as BNPLPlan;
        expect(safeToSpend([provider], [], [checking, savings], [plan]).unpaidDebts).toBe(40);
        expect(budgetLimit('klarna', [provider], [], NOV, [plan])).toMatchObject({ limit: 40 });
        expect(upcomingFor('klarna', [provider], [], TODAY, [plan])).toEqual([{ minPayment: 40, daysUntil: 15 }]);
    });
    it('a BNPL provider with no plans, on its minimum, gets the same cap on every screen', () => {
        const provider: Debt = { id: 'legacy', name: 'Old BNPL', type: 'bnpl', balance: 20, rate: 0, minPayment: 25, dueDate: 20 };
        expect(safeToSpend([provider]).unpaidDebts).toBe(20);
        expect(budgetLimit('legacy', [provider])).toMatchObject({ limit: 20 });
        expect(upcomingFor('legacy', [provider])).toEqual([{ minPayment: 20, daysUntil: 15 }]);
    });
});
