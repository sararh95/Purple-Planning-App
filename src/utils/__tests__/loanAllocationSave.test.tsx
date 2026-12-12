import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// Render the real provider. Its React state deliberately never refreshes here:
// saves must read Firestore rather than trusting that stale empty state.
const store = vi.hoisted(() => ({
    docs: new Map<string, Record<string, any>>(), failIncome: false,
    tail: Promise.resolve() as Promise<unknown>,
    beforeTransaction: undefined as (() => void) | undefined,
}));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { uid: 'synthetic' } }) }));
vi.mock('../../config/firebase', () => ({ db: {} }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));
vi.mock('firebase/firestore', async importOriginal => {
    const actual = await importOriginal<typeof import('firebase/firestore')>();
    type Ref = { path: string; id: string };
    const ref = (...parts: string[]): Ref => ({ path: parts.join('/'), id: parts[parts.length - 1] });
    const snapshot = (r: Ref) => {
        const value = structuredClone(store.docs.get(r.path));
        return { id: r.id, ref: r, exists: () => value !== undefined, data: () => value };
    };
    return { ...actual,
        doc: (_db: unknown, ...parts: string[]) => ref(...parts),
        collection: (_db: unknown, ...parts: string[]) => ref(...parts),
        getDocsFromServer: async (r: Ref) => ({ docs: [...store.docs.keys()]
            .filter(path => path.startsWith(`${r.path}/`)).map(path => snapshot(ref(...path.split('/')))) }),
        runTransaction: (_db: unknown, update: (tx: unknown) => Promise<void>) => {
            // Serialize transactions so the losing tab observes the winner's
            // record, as a Firestore retry after an absence-read conflict does.
            const result = store.tail.then(async () => {
                store.beforeTransaction?.();
                store.beforeTransaction = undefined;
                const pending: Array<() => void> = [];
                await update({
                    get: async (r: Ref) => snapshot(r),
                    set: (r: Ref, data: Record<string, unknown>) => {
                        if (store.failIncome && r.path.includes('/transactions/')) throw Object.assign(new Error('Income write refused'), { code: 'permission-denied' });
                        pending.push(() => store.docs.set(r.path, structuredClone(data)));
                    },
                });
                pending.forEach(write => write());
            });
            store.tail = result.catch(() => undefined);
            return result;
        },
    };
});
import { FinanceProvider, useFinance } from '../../context/FinanceContext';

const base = 'users/synthetic';
const records = () => [...store.docs.entries()].filter(([path]) => path.includes('/loanAllocations/')).map(([, value]) => value);
const income = () => [...store.docs.entries()].filter(([path]) => path.includes('/transactions/')).map(([, value]) => value);
function context() {
    let finance!: ReturnType<typeof useFinance>;
    function Probe() { finance = useFinance(); return null; }
    renderToStaticMarkup(<FinanceProvider><Probe /></FinanceProvider>);
    return finance;
}
const allocation = (monthlyAmount = 2500, endMonth = '2027-02', lastMonthAmount = monthlyAmount) => ({
    debtId: 'loan', startMonth: '2026-11', endMonth, totalAmount: 10000,
    monthlyAmount, lastMonthAmount, description: 'Synthetic disbursement',
});

describe('student loan allocation saves (BL-O203, BL-O204)', () => {
    beforeEach(() => {
        store.docs.clear(); store.failIncome = false; store.tail = Promise.resolve(); store.beforeTransaction = undefined;
        store.docs.set(`${base}/debts/loan`, { id: 'loan', name: 'Synthetic Loan', type: 'student_loan', balance: 10000 });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('saves exact-cent income with the existing fields and leaves the debt unchanged', async () => {
        expect(await context().addLoanAllocation(allocation(3333.33, '2027-01', 3333.34))).toBe(true);
        expect(income().map(row => row.amount)).toEqual([3333.33, 3333.33, 3333.34]);
        expect(income().map(row => [row.type, row.category, row.linkedDebtId, row.isRecurring])).toEqual([
            ['income', 'Student Loan Income', 'loan', false], ['income', 'Student Loan Income', 'loan', false], ['income', 'Student Loan Income', 'loan', false],
        ]);
        expect(income().map(row => row.date)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
        expect(records()).toHaveLength(1);
        expect(store.docs.get(`${base}/debts/loan`)?.balance).toBe(10000);
    });

    it('guards a double submit before awaiting a server read', async () => {
        const finance = context();
        const first = finance.addLoanAllocation(allocation());
        const second = finance.addLoanAllocation(allocation());
        expect(await Promise.all([first, second])).toEqual([true, false]);
        expect(income()).toHaveLength(4);
        expect(records()).toHaveLength(1);
    });

    it('refuses a second full allocation even when React state is still empty after the save', async () => {
        const finance = context();
        expect(await finance.addLoanAllocation(allocation())).toBe(true);
        expect(finance.loanAllocations).toEqual([]);
        expect(await finance.addLoanAllocation(allocation())).toBe(false);
        expect(income()).toHaveLength(4);
        expect(records()).toHaveLength(1);
    });

    it('allows only one of two competing tabs to consume the same remainder', async () => {
        const first = context();
        const second = context();
        expect(await Promise.all([first.addLoanAllocation(allocation(1000)), second.addLoanAllocation(allocation(1000))])).toEqual([true, false]);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(4000);
        expect(records()).toHaveLength(1);
        expect(records()[0].totalAmount).toBe(4000);
        // A deliberate refreshed request for the remainder still works.
        expect(await second.addLoanAllocation(allocation(1500))).toBe(true);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(10000);
    });

    it('leaves neither record nor rows when an income write fails, then permits a retry', async () => {
        const finance = context();
        store.failIncome = true;
        expect(await finance.addLoanAllocation(allocation())).toBe(false);
        expect(records()).toEqual([]);
        expect(income()).toEqual([]);
        store.failIncome = false;
        expect(await finance.addLoanAllocation(allocation())).toBe(true);
        expect(income()).toHaveLength(4);
    });

    it('checks the current server principal rather than a stale preview', async () => {
        store.docs.set(`${base}/debts/loan`, { id: 'loan', type: 'student_loan', balance: 10100,
            studentLoanDetails: { originalPrincipal: 10000, originationFee: 100 } });
        const finance = context();
        expect(await finance.addLoanAllocation(allocation())).toBe(false);
        expect(records()).toEqual([]);
        expect(income()).toEqual([]);
        expect(await finance.addLoanAllocation(allocation(2475))).toBe(true);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(9900);
    });

    it('keeps an old over-allocation untouched and refuses more income', async () => {
        const old = { ...allocation(), id: 'old' };
        delete (old as { lastMonthAmount?: number }).lastMonthAmount;
        store.docs.set(`${base}/loanAllocations/old`, old);
        store.docs.set(`${base}/loanAllocations/duplicate`, { ...old, id: 'duplicate' });
        store.docs.set(`${base}/transactions/old-income`, { id: 'old-income', type: 'income', category: 'Student Loan Income',
            linkedDebtId: 'loan', amount: 20000, date: '2026-10-01', description: 'Synthetic legacy income' });
        const before = structuredClone(store.docs);
        expect(await context().addLoanAllocation(allocation())).toBe(false);
        expect(store.docs).toEqual(before);
    });

    it('example 1: refuses $6,000 more after an Income edit raises scheduled income to $10,000', async () => {
        expect(await context().addLoanAllocation(allocation(1000))).toBe(true);
        const path = [...store.docs.keys()].find(path => path.includes('/transactions/'))!;
        store.docs.set(path, { ...store.docs.get(path)!, amount: 7000 });
        expect(await context().addLoanAllocation(allocation(1500))).toBe(false);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(10000);
        expect(records()).toHaveLength(1);
    });

    it('example 2: permits a new full allocation after every income row is deleted and reloaded', async () => {
        expect(await context().addLoanAllocation(allocation())).toBe(true);
        const history = structuredClone(records());
        for (const path of store.docs.keys()) if (path.includes('/transactions/')) store.docs.delete(path);
        expect(await context().addLoanAllocation(allocation())).toBe(true);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(10000);
        expect(records()).toHaveLength(2);
        expect(records()).toEqual(expect.arrayContaining(history));
    });

    it('counts legacy income without records, but not a loan payment or other linked income', async () => {
        store.docs.set(`${base}/transactions/legacy`, { id: 'legacy', type: 'income', category: 'Student Loan Income',
            linkedDebtId: 'loan', amount: 4000, date: '2026-10-01', description: 'Synthetic legacy income' });
        store.docs.set(`${base}/transactions/payment`, { id: 'payment', type: 'expense', category: 'Debt',
            linkedDebtId: 'loan', amount: 9000, date: '2026-10-01', description: 'Synthetic loan payment' });
        store.docs.set(`${base}/transactions/refund`, { id: 'refund', type: 'income', category: 'Refund',
            linkedDebtId: 'loan', amount: 9000, date: '2026-10-01', description: 'Synthetic refund' });
        expect(await context().addLoanAllocation(allocation(2500))).toBe(false);
        expect(await context().addLoanAllocation(allocation(1500))).toBe(true);
        expect(income().filter(row => row.category === 'Student Loan Income').reduce((sum, row) => sum + row.amount, 0)).toBe(10000);
    });

    it('makes room when Income edits a row down and preserves both history records', async () => {
        expect(await context().addLoanAllocation(allocation())).toBe(true);
        const path = [...store.docs.keys()].find(path => path.includes('/transactions/'))!;
        store.docs.set(path, { ...store.docs.get(path)!, amount: 500 });
        expect(await context().addLoanAllocation(allocation(500))).toBe(true);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(10000);
        expect(records()).toHaveLength(2);
    });

    it('still blocks competing tabs after deletion returns the allocated cents to zero', async () => {
        expect(await context().addLoanAllocation(allocation())).toBe(true);
        for (const path of store.docs.keys()) if (path.includes('/transactions/')) store.docs.delete(path);
        const first = context();
        const second = context();
        expect(await Promise.all([first.addLoanAllocation(allocation(1000)), second.addLoanAllocation(allocation(1000))])).toEqual([true, false]);
        expect(income().reduce((sum, row) => sum + row.amount, 0)).toBe(4000);
        expect(records()).toHaveLength(2);
    });

    it.each(['amount', 'deleted', 'category'] as const)('rechecks income %s inside the transaction before saving', async change => {
        expect(await context().addLoanAllocation(allocation(1000))).toBe(true);
        const path = [...store.docs.keys()].find(path => path.includes('/transactions/'))!;
        store.beforeTransaction = () => {
            if (change === 'deleted') store.docs.delete(path);
            else store.docs.set(path, { ...store.docs.get(path)!, ...(change === 'amount' ? { amount: 7000 } : { category: 'Refund' }) });
        };
        expect(await context().addLoanAllocation(allocation(1500))).toBe(false);
        expect(records()).toHaveLength(1);
        expect(income()).toHaveLength(change === 'deleted' ? 3 : 4);
    });

    it('can allocate an unscheduled original principal even if the loan balance is now zero', async () => {
        store.docs.set(`${base}/debts/loan`, { id: 'loan', type: 'student_loan', balance: 0,
            studentLoanDetails: { originalPrincipal: 10000 } });
        expect(await context().addLoanAllocation(allocation())).toBe(true);
        expect(records()[0].totalAmount).toBe(10000);
        expect(store.docs.get(`${base}/debts/loan`)?.balance).toBe(0);
    });
});
