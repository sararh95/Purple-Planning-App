import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { missingPaymentPlan } from './missingBNPLPayment.fixture';

// Exercise the real context command. Only Firebase's I/O boundary is replaced:
// transactions stage writes atomically and retry on a concurrent commit.
const store = vi.hoisted(() => ({ docs: new Map<string, any>(), revision: 0, attemptedWrites: 0, errors: [] as string[], successes: [] as string[],
    snapshotOptions: undefined as any, snapshotCallback: undefined as any, snapshotError: undefined as any, uid: 'qa' }));
vi.mock('../../config/firebase', () => ({ db: {} }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { uid: store.uid } }) }));
vi.mock('react-hot-toast', () => ({ default: {
    error: (message: string) => store.errors.push(message), success: (message: string) => store.successes.push(message)
} }));
vi.mock('firebase/firestore', async original => ({
    ...await original<typeof import('firebase/firestore')>(),
    doc: (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }),
    collection: (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }),
    query: (ref: unknown) => ref,
    onSnapshot: (_query: unknown, options: unknown, callback: unknown, onError: unknown) => {
        store.snapshotOptions = options; store.snapshotCallback = callback; store.snapshotError = onError;
        return () => undefined;
    },
    runTransaction: async (_db: unknown, command: (tx: any) => Promise<unknown>) => {
        for (let attempt = 0; attempt < 3; attempt++) {
            const revision = store.revision;
            const view = structuredClone(store.docs);
            const writes: (() => void)[] = [];
            const result = await command({
                get: async ({ path }: { path: string }) => {
                    if (writes.length) throw new Error('Read after write');
                    return { exists: () => view.has(path), data: () => structuredClone(view.get(path)) };
                },
                set: ({ path }: { path: string }, row: unknown) => {
                    store.attemptedWrites++;
                    writes.push(() => store.docs.set(path, structuredClone(row)));
                },
                update: ({ path }: { path: string }, patch: unknown) => {
                    store.attemptedWrites++;
                    writes.push(() => store.docs.set(path, { ...store.docs.get(path), ...patch as object }));
                },
                delete: ({ path }: { path: string }) => {
                    store.attemptedWrites++;
                    writes.push(() => store.docs.delete(path));
                },
            });
            if (revision !== store.revision) continue;
            writes.forEach(write => write());
            if (writes.length) store.revision++;
            return result;
        }
        throw new Error('Transaction retries exhausted');
    },
}));
import { FinanceProvider, useFinance } from '../../context/FinanceContext';

const planPath = 'users/qa/debts/afterpay/bnpl_plans/boots';
const expected = 'account:checking=2500,account:savings=2500|unrecorded=';
function mountedFinance() {
    let finance!: ReturnType<typeof useFinance>;
    function Probe() { finance = useFinance(); return null; }
    // SSR deliberately has an empty client transactions list. The plan's real
    // transactionIds, supplied by onTransactionWrite, must drive command reads.
    renderToStaticMarkup(<FinanceProvider><Probe /></FinanceProvider>);
    return finance;
}
function command() {
    const finance = mountedFinance();
    return (preview = expected, unrecordedTo?: { kind: 'account'; id: string }, date = '2026-11-04') =>
        finance.refundBNPLPlan('afterpay', 'boots', date, { expected: preview, unrecordedTo });
}
beforeEach(() => {
    store.uid = 'qa';
    store.docs.clear(); store.errors = []; store.successes = []; store.revision = 0; store.attemptedWrites = 0;
    store.docs.set(planPath, { id: 'boots', userId: 'qa', merchant: 'QA Boots', status: 'active', remainingBalance: 50, totalAmount: 100,
        installments: ['b1', 'b2', 'b3', 'b4'].map((id, i) => ({ id, amount: 25, dueDate: '2026-11-01', status: i < 2 ? 'paid' : 'pending',
            ...(i < 2 ? { transactionIds: [`seed-${id}`] } : {}) })) });
    for (const [i, account] of ['checking', 'savings'].entries()) {
        store.docs.set(`users/qa/accounts/${account}`, { id: account, type: 'checking', balance: 500 });
        store.docs.set(`users/qa/transactions/seed-b${i + 1}`, { id: `seed-b${i + 1}`, type: 'expense', amount: 25,
            date: i ? '2026-11-01' : '2026-10-20', category: 'Debt', description: 'QA payment', linkedDebtId: 'afterpay',
            linkedPlanId: 'boots', linkedInstallmentId: `b${i + 1}`, sourceAccountId: account });
    }
});
const refunds = () => [...store.docs.values()].filter(row => row.isPlanRefund);

describe('B6 atomic refund command', () => {
    it.each([15, 16])('bounds atomic refund undo across %s edited months (BL-O218)', async months => {
        const ids = Array.from({ length: months }, (_, i) => `refund-${i}`);
        Object.assign(store.docs.get(planPath), { status: 'refunded', refundTransactionIds: ids });
        ids.forEach((id, i) => store.docs.set(`users/qa/transactions/${id}`, {
            id, isPlanRefund: true, linkedDebtId: 'afterpay', linkedPlanId: 'boots', amount: 1, type: 'income',
            date: `${2030 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}-01`
        }));
        const before = structuredClone(store.docs);
        expect(await mountedFinance().deleteTransaction(ids[0])).toBe(months <= 15);
        if (months > 15) {
            expect(store.errors[0]).toContain('15 months');
            expect(store.attemptedWrites).toBe(0);
            expect(store.docs).toEqual(before);
        } else {
            expect(ids.some(id => store.docs.has(`users/qa/transactions/${id}`))).toBe(false);
            expect(store.docs.get(planPath).status).toBe('active');
        }
    });

    it.each(['no receipt', 'settled deletion receipt'])('refuses the exact missing-payment plan with %s and writes nothing', async receipt => {
        store.uid = 'u'; store.docs.clear();
        store.docs.set('users/u/debts/p/bnpl_plans/boots', structuredClone(missingPaymentPlan));
        if (receipt === 'settled deletion receipt') store.docs.set('users/u/_paymentState/tx_deleted-payment', { row: null, effects: {}, version: 1 });
        const before = structuredClone(store.docs);
        const result = await mountedFinance().refundBNPLPlan('p', 'boots', '2026-11-04', { expected: '|unrecorded=i1:2500:no-payment-row' });
        expect(result).toEqual({ ok: false, reason: 'write-failed' });
        expect(store.errors[0]).toContain('still processing');
        expect(store.attemptedWrites).toBe(0);
        expect(store.docs).toEqual(before);
    });

    it('refuses the identical visible plan while a missing payment deletion is in flight', async () => {
        store.uid = 'u'; store.docs.clear();
        store.docs.set('users/u/debts/p/bnpl_plans/boots', structuredClone(missingPaymentPlan));
        store.docs.set('users/u/_paymentState/tx_deleted-payment', { version: 1,
            row: { type: 'expense', amount: 25, linkedDebtId: 'p', linkedPlanId: 'boots', linkedInstallmentId: 'i1', sourceAccountId: 'checking' },
            effects: { 'users/u/accounts/checking': -2500, 'users/u/debts/p/bnpl_plans/boots': -2500 } });
        const before = structuredClone(store.docs);
        expect(await mountedFinance().refundBNPLPlan('p', 'boots', '2026-11-04', { expected: '|unrecorded=i1:2500:no-payment-row' }))
            .toEqual({ ok: false, reason: 'write-failed' });
        expect(store.errors[0]).toContain('still processing');
        expect(store.attemptedWrites).toBe(0);
        expect(store.docs).toEqual(before);
    });

    it('waits for server metadata even when the plan documents themselves did not change', () => {
        const seen: boolean[] = [];
        mountedFinance().subscribeToBNPLPlans('afterpay', (_plans, ready) => seen.push(ready));
        expect(store.snapshotOptions).toEqual({ includeMetadataChanges: true });
        const docs = [{ data: () => store.docs.get(planPath) }];
        for (const metadata of [{ fromCache: true, hasPendingWrites: false }, { fromCache: false, hasPendingWrites: true }, { fromCache: false, hasPendingWrites: false }]) {
            store.snapshotCallback({ docs, metadata });
        }
        expect(seen).toEqual([false, false, true]);
    });

    it('reports a failed plan subscription as an error rather than endless loading', () => {
        const seen: unknown[] = [];
        mountedFinance().subscribeToBNPLPlans('afterpay', (plans, ready, failed) => seen.push({ plans, ready, failed }));
        expect(store.snapshotError).toBeTypeOf('function');
        store.snapshotError(new Error('permission-denied'));
        expect(seen).toEqual([{ plans: null, ready: false, failed: true }]);
    });

    it.each([false, true])('refunds a paid installment with no named row, destination picked: %s', async picked => {
        store.docs.get(planPath).installments.forEach((row: any) => { delete row.transactionIds; });
        store.docs.delete('users/qa/transactions/seed-b1');
        store.docs.delete('users/qa/transactions/seed-b2');
        const unrecorded = '|unrecorded=b1:2500:no-payment-row,b2:2500:no-payment-row';
        expect(await command()((picked ? 'account:checking=5000' : '') + unrecorded,
            picked ? { kind: 'account', id: 'checking' } : undefined)).toEqual({ ok: true });
        expect(refunds()).toHaveLength(1);
        expect(refunds()[0]).toMatchObject(picked
            ? { type: 'income', amount: 50, sourceAccountId: 'checking' }
            : { type: 'transfer', amount: 0 });
        expect(store.docs.get(planPath).status).toBe('refunded');
    });

    it('uses server payment sources even when the client has no payment rows', async () => {
        expect(await command()()).toEqual({ ok: true });
        expect(refunds().map(row => [row.sourceAccountId, row.amount])).toEqual([['checking', 25], ['savings', 25]]);
        expect(store.docs.get(planPath).installments.map((row: any) => row.status)).toEqual(['paid', 'paid', 'cancelled', 'cancelled']);
    });

    it('refuses a stale dialog fingerprint with a plain explanation and no writes', async () => {
        const before = structuredClone(store.docs);
        expect(await command()('|unrecorded=')).toEqual({ ok: false, reason: 'write-failed' });
        expect(store.errors[0]).toContain('Payments on this plan changed');
        expect(store.docs).toEqual(before);
        expect(store.attemptedWrites).toBe(0);
    });

    it('validates every refund part before scheduling any write', async () => {
        store.docs.get('users/qa/transactions/seed-b2').amount = Infinity;
        const before = structuredClone(store.docs);
        expect(await command()('account:checking=2500,account:savings=Infinity|unrecorded=')).toEqual({ ok: false, reason: 'write-failed' });
        expect(store.errors[0]).toContain('refund details are invalid');
        expect(store.attemptedWrites).toBe(0);
        expect(store.docs).toEqual(before);
    });

    it('refuses an invalid date in plain words and writes nothing', async () => {
        expect(await command()(expected, undefined, '2026-02-31')).toEqual({ ok: false, reason: 'write-failed' });
        expect(store.errors).toEqual(['Pick a valid refund date.']);
        expect(store.attemptedWrites).toBe(0);
    });

    it('refuses a deleted unrecorded destination and writes nothing', async () => {
        expect(await command()(expected, { kind: 'account', id: 'deleted' })).toEqual({ ok: false, reason: 'write-failed' });
        expect(store.errors[0]).toContain('no longer exists');
        expect(store.attemptedWrites).toBe(0);
    });

    it('finishes quietly with no writes when another tab already refunded the plan', async () => {
        store.docs.get(planPath).status = 'refunded';
        expect(await command()('|unrecorded=')).toEqual({ ok: true });
        expect(store.attemptedWrites).toBe(0);
        expect(store.errors).toEqual([]);
        expect(store.successes).toEqual([]);
    });

    it('retries simultaneous refunds as a quiet success without duplicating either part', async () => {
        const first = command(); const second = command();
        expect(await Promise.all([first(), second()])).toEqual([{ ok: true }, { ok: true }]);
        expect(refunds()).toHaveLength(2);
        expect(store.errors).toEqual([]);
        expect(store.successes).toHaveLength(1);
    });
});
