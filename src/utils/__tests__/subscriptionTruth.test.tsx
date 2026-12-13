import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node has no DOM package. As in bnplRefundDialog.test.tsx, retain hook state
// and run effect cleanup between renders. Render the real provider and context
// consumer; replace only React's client hooks and Firebase's external I/O.
const runner = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[] }));
vi.mock('react', async original => {
    const actual = await original<typeof import('react')>();
    const slot = () => runner.slots[runner.index++] ??= {};
    const changed = (a?: unknown[], b?: unknown[]) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    const useState = (initial: unknown) => {
        const s = slot();
        if (!('value' in s)) s.value = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [s.value, (next: any) => { s.value = typeof next === 'function' ? next(s.value) : next; }];
    };
    const useMemo = (create: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (changed(s.deps, deps)) { s.value = create(); s.deps = deps; }
        return s.value;
    };
    const useRef = (initial: unknown) => { const s = slot(); if (!("value" in s)) s.value = { current: initial }; return s.value; }; const useCallback = (callback: unknown, deps?: unknown[]) => useMemo(() => callback, deps);
    const useEffect = (effect: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (changed(s.deps, deps)) {
            s.deps = deps;
            runner.effects.push(() => { s.cleanup?.(); s.cleanup = effect(); });
        }
    };
    const hooks = { useRef, useState, useMemo, useCallback, useEffect };
    return { ...actual, ...hooks, default: { ...actual, ...hooks } };
});



const io = vi.hoisted(() => ({ listeners: [] as any[], records: new Map<string, any>() }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(() => undefined, { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), success: vi.fn() }) }));
vi.mock('../../config/firebase', () => ({ db: {} }));
const auth = vi.hoisted(() => ({ user: { uid: 'subscription-qa' } }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('firebase/firestore', async original => {
    const actual = await original<typeof import('firebase/firestore')>();
    const ref = (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') });
    const read = async (target: any) => ({ exists: () => io.records.has(target.path), data: () => io.records.get(target.path) });
    const write = async (target: any, value: any) => { io.records.set(target.path, { ...io.records.get(target.path), ...value }); };
    return { ...actual, doc: ref, collection: ref, collectionGroup: (_db: unknown, name: string) => ({ path: name }),
        query: (target: unknown) => target, setDoc: write, updateDoc: write,
        onSnapshot: (target: any, _options: unknown, next: any) => { io.listeners.push({ target, next }); return () => undefined; },
        runTransaction: async (_db: unknown, callback: any) => callback({ get: read, set: write, update: write }),
    };
});
import { FinanceProvider, useFinance } from '../../context/FinanceContext';
import SubscriptionsScreen from '../../pages/Subscriptions';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import { subscriptionPaymentStatus } from '../subscriptionMatching';
import { subscriptionPaymentCategory } from '../subscriptionMatching';
import { dashboardBudgets } from '../dashboardData';
import { cashAvailability } from '../cashAvailability';
import type { Subscription, Transaction } from '../../types';
let finance: ReturnType<typeof useFinance>;
function Probe() { finance = useFinance(); return null; }
function render(screen = false) {
    runner.index = 0;
    const html = renderToStaticMarkup(<FinanceProvider><Probe />{screen && <SubscriptionsScreen />}</FinanceProvider>);
    runner.effects.splice(0).forEach(effect => effect());
    return html;
}
const path = (name: string) => 'users/subscription-qa/' + name;
const sub = (over: Partial<Subscription> = {}): Subscription => ({ id: 'stream', name: 'Stream', cost: 15, category: 'Entertainment',
    renewalDate: '2026-11-20', startDate: '2026-11-20', frequency: 'Monthly', renewalType: 'Automatic', usage: 'High', logoText: 'S', logoColor: '#fff', logoBg: '#000', ...over });
const payment = (over: Partial<Transaction> = {}): Transaction => ({ id: 'paid', amount: 15, category: 'Stream', description: 'Stream', type: 'expense', date: '2026-11-05', linkedSubscriptionId: 'stream', linkedSubscriptionDate: '2026-11-20', ...over });
const checkingPayer = { kind: 'account', id: 'checking' } as const;
function deliver(name: string, rows: any[]) {
    for (const row of rows) io.records.set(path(name + '/' + row.id), row);
    for (const listener of io.listeners.filter(l => l.target.path === path(name))) listener.next({
        docs: rows.map(row => ({ id: row.id, data: () => row })), empty: !rows.length, metadata: { fromCache: false }
    });
}
function boot(subscription: Subscription, transactions: Transaction[] = [], budgets: any[] = []) {
    render();
    for (const listener of io.listeners) listener.next({ docs: [], empty: true, exists: () => false, metadata: { fromCache: false } });
    deliver('subscriptions', [subscription]); deliver('transactions', transactions); deliver('budgets', budgets);
    deliver('accounts', [{ id: 'checking', name: 'Checking', type: 'checking', balance: 2000 }]);
    render();
}
async function offers() { render(); await vi.advanceTimersByTimeAsync(2100); render(); return finance.pendingRecurringConfirmations; }
const saved = () => io.records.get(path('subscriptions/stream')) as Subscription;
beforeEach(() => {
    runner.slots = []; runner.effects = []; runner.index = 0; io.listeners = []; io.records.clear();
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 5, 12)); vi.stubGlobal('localStorage', { getItem: () => null });
});
afterEach(() => { runner.slots.forEach(slot => slot.cleanup?.()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('subscription truth regressions', () => {
    it.each([false, true])('BL-O214 edits on November 5 and 10 never invent a November 6 bill (closed between edits: %s)', async closed => {
        boot(sub({ startDate: '2026-10-20', renewalDate: '2026-10-20', autoPayEnabled: true }));
        await finance.updateSubscription('stream', { renewalDate: '2026-12-06' });
        deliver('subscriptions', [saved()]); render();
        expect(subscriptionPaymentStatus(saved(), [], 2026, 10, [saved()])).toEqual([]);
        if (closed) { deliver('monthlyClosures', [{ id: '2026-11', status: 'finalized', isClosed: true }]); render(); }
        vi.setSystemTime(new Date(2026, 10, 10, 12));
        await finance.updateSubscription('stream', { cost: 20 });
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, [], 2026, 10, [edited])).toEqual([]);
        expect(cashAvailability({ accounts: [{ type: 'checking', balance: 2000 } as any], goals: [], subscriptions: [edited], transactions: [], debts: [], bnplPlans: [], today: new Date(2026, 10, 10) }).available).toBe(2000);
        deliver('subscriptions', [edited]); render();
        expect((await offers()).some(row => row.date === '2026-11-06')).toBe(false);
        expect(subscriptionPaymentStatus(edited, [], 2026, 11, [edited])).toMatchObject([{ projectedDate: '2026-12-06', remaining: 20 }]);
    });
    it('BL-O216 a legacy $10 plus the confirmed $5.01 settles the $15.01 November 2 bill after reload', async () => {
        boot(sub({ cost: 15.01, startDate: '2026-11-02', renewalDate: '2026-11-02', autoPayEnabled: true }),
            [payment({ amount: 10, date: '2026-11-01', linkedSubscriptionDate: undefined })]);
        expect(await offers()).toMatchObject([{ date: '2026-11-02', remaining: 5.01 }]);
        await finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer);
        const rows = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([, value]) => value);
        const edited = saved(); runner.slots.forEach(slot => slot.cleanup?.()); runner.slots = []; io.listeners = [];
        boot(edited, rows);
        expect(await offers()).toHaveLength(0);
        expect(rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0)).toBe(1501);
        expect(subscriptionPaymentStatus(edited, rows, 2026, 10, [edited])).toMatchObject([{ paidAmount: 15.01, remaining: 0 }]);
        expect(cashAvailability({ accounts: [{ type: 'checking', balance: 1984.99 } as any], goals: [], subscriptions: [edited], transactions: rows, debts: [], bnplPlans: [], today: new Date(2026, 10, 5) }).available).toBe(1984.99);
        runner.index = runner.slots.length;
        expect(useCalendarEvents({ subscriptions: [edited], transactions: rows, debts: [], budgets: [], bnplPlans: [], currentDate: new Date(2026, 10, 1) }).monthlyStats).toMatchObject({ totalExpected: 15.01, totalPaid: 15.01, remaining: 0 });
    });
    it('BL-O216 a weekly legacy payment stays on its occurrence after a top-up and never pays the other week or month', async () => {
        boot(sub({ cost: 15.01, frequency: 'Weekly', startDate: '2026-11-02', renewalDate: '2026-11-02', endDate: '2026-11-10', autoPayEnabled: true }),
            [payment({ amount: 10, date: '2026-11-01', linkedSubscriptionDate: undefined })]);
        vi.setSystemTime(new Date(2026, 10, 10, 12));
        expect(await offers()).toMatchObject([{ date: '2026-11-02', remaining: 5.01 }, { date: '2026-11-09', remaining: 15.01 }]);
        await finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer);
        const rows = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([, value]) => value);
        const edited = saved(); runner.slots.forEach(slot => slot.cleanup?.()); runner.slots = []; io.listeners = [];
        boot(edited, rows);
        expect(await offers()).toMatchObject([{ date: '2026-11-09', remaining: 15.01 }]);
        expect(await offers()).toHaveLength(1);
        expect(subscriptionPaymentStatus(edited, rows, 2026, 10, [edited])).toMatchObject([{ projectedDate: '2026-11-02', paidAmount: 15.01, remaining: 0 }, { projectedDate: '2026-11-09', paidAmount: 0, remaining: 15.01 }]);
        expect(subscriptionPaymentStatus(sub({ cost: 15.01, renewalDate: '2026-12-02' }), rows, 2026, 11, [edited])).toMatchObject([{ paidAmount: 0, remaining: 15.01 }]);
    });
    it('BL-O214 the first cost edit keeps a November 20 bill settled by a November 1 legacy $15 payment', async () => {
        const paid = payment({ date: '2026-11-01', linkedSubscriptionDate: undefined });
        boot(sub(), [paid]);
        expect(subscriptionPaymentStatus(sub(), [paid], 2026, 10, [sub()])).toMatchObject([{ remaining: 0 }]);
        await finance.updateSubscription('stream', { cost: 20 });
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, [paid], 2026, 10, [edited])).toMatchObject([{ projectedDate: '2026-11-20', paidAmount: 15, remaining: 0 }]);
        expect(cashAvailability({ accounts: [{ type: 'checking', balance: 1985 } as any], goals: [], subscriptions: [edited], transactions: [paid], debts: [], bnplPlans: [], today: new Date(2026, 10, 5) }).available).toBe(1985);
        expect(subscriptionPaymentStatus(edited, [], 2026, 11, [edited])).toMatchObject([{ remaining: 20 }]);
    });
    it('BL-O214 moving Next Renewal keeps the paid $15 occurrence and $1985 safe to spend', async () => {
        const paid = payment(); boot(sub(), [paid]);
        expect(await finance.updateSubscription('stream', { renewalDate: '2026-12-25' })).toBe(true);
        const edited = saved();
        const available = cashAvailability({ accounts: [{ type: 'checking', balance: 1985 } as any], goals: [], subscriptions: [edited], transactions: [paid], debts: [], bnplPlans: [], today: new Date(2026, 10, 5) });
        expect(available.available).toBe(1985);
        expect(subscriptionPaymentStatus(edited, [paid], 2026, 10, [edited])).toMatchObject([{ projectedDate: '2026-11-20', remaining: 0 }]);
        expect(subscriptionPaymentStatus(edited, [], 2026, 11, [edited])).toMatchObject([{ projectedDate: '2026-12-25', remaining: 15 }]);
    });
    it('BL-O214 raising $15 to $20 keeps a settled closed month at zero owed', async () => {
        const paid = payment({ linkedSubscriptionDate: '2026-10-20', date: '2026-10-20' });
        boot(sub({ startDate: '2026-10-20', renewalDate: '2026-10-20' }), [paid]);
        deliver('monthlyClosures', [{ id: '2026-10', status: 'finalized', isClosed: true }]); render();
        expect(await finance.updateSubscription('stream', { cost: 20 })).toBe(true);
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, [paid], 2026, 9, [edited])).toMatchObject([{ remaining: 0, paidAmount: 15 }]);
        expect(subscriptionPaymentStatus(edited, [], 2026, 11, [edited])).toMatchObject([{ remaining: 20 }]);
    });
    it('BL-O214 changing frequency keeps the old closed monthly occurrence', async () => {
        const paid = payment({ linkedSubscriptionDate: '2026-10-20', date: '2026-10-20' });
        boot(sub({ startDate: '2026-10-20', renewalDate: '2026-10-20' }), [paid]);
        await finance.updateSubscription('stream', { frequency: 'Weekly' });
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, [paid], 2026, 9, [edited])).toMatchObject([{ projectedDate: '2026-10-20', remaining: 0 }]);
        expect(subscriptionPaymentStatus(edited, [], 2026, 11, [edited])).toHaveLength(5);
    });
    it('BL-O214 a closed Calendar keeps the paid amount and obligation total after a cost edit', async () => {
        const paid = payment({ linkedSubscriptionDate: '2026-10-20', date: '2026-10-20' });
        boot(sub({ startDate: '2026-10-20', renewalDate: '2026-10-20' }), [paid]);
        await finance.updateSubscription('stream', { cost: 20 });
        runner.index = runner.slots.length;
        const calendar = useCalendarEvents({ subscriptions: [saved()], transactions: [paid], debts: [], budgets: [], bnplPlans: [], currentDate: new Date(2026, 9, 1) });
        expect(calendar.monthlyStats).toMatchObject({ totalExpected: 15, totalPaid: 15, remaining: 0 });
        expect(calendar.eventsByDay.get(20)).toMatchObject([{ amount: 15, isPaid: true }]);
    });
    it('BL-O215 auto-pay uses the imported Stream budget category', async () => {
        boot(sub({ startDate: '2026-11-02', renewalDate: '2026-11-02', autoPayEnabled: true }), [], [{ id: 'stream-budget', category: 'Stream', month: '2026-11', limit: 15, spent: 0 }]);
        await offers(); await finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer);
        const rows = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([,value]) => value);
        expect(rows).toMatchObject([{ category: 'Stream', amount: 15, linkedSubscriptionDate: '2026-11-02' }]);
    });
    it('BL-O216 confirming the newer weekly bill still offers the older unpaid bill after reload', async () => {
        boot(sub({ startDate: '2026-10-26', renewalDate: '2026-10-26', frequency: 'Weekly', autoPayEnabled: true }));
        expect(await offers()).toHaveLength(2);
        await finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer);
        const txs = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([,value]) => value);
        const edited = saved(); runner.slots.forEach(slot => slot.cleanup?.()); runner.slots = []; io.listeners = [];
        boot(edited, txs);
        expect((await offers()).map(row => row.date)).toEqual(['2026-10-26']);
    });
    it('BL-O216 a corrected auto-pay offers the exact-cent remainder and can settle it without overwriting the original', async () => {
        boot(sub({ cost: 15.01, startDate: '2026-11-02', renewalDate: '2026-11-02', autoPayEnabled: true, lastAutoPaidDate: '2026-11-02' }),
            [payment({ id: 'subscription_stream_2026-11-02', amount: 10, linkedSubscriptionDate: '2026-11-02', date: '2026-11-02' })]);
        expect(await offers()).toMatchObject([{ date: '2026-11-02', remaining: 5.01 }]);
        await Promise.all([finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer), finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer)]);
        const rows = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([,value]) => value);
        expect(rows).toHaveLength(2);
        expect(rows.map(row => row.amount).sort((a,b) => a-b)).toEqual([5.01, 10]);
        deliver('transactions', rows); render(); expect(await offers()).toHaveLength(0);
    });
    it.each([['Yearly', 120, '10.00'], ['Weekly', 15, '65.00']] as const)('BL-O217 savings tip uses the monthly equivalent for %s charges', (frequency, cost, monthly) => {
        boot(sub({ frequency, cost, usage: 'Low', startDate: '2026-11-01' }));
        const tip = render(true).match(/You haven&#x27;t used[\s\S]*?<\/p>/)?.[0].replace(/<[^>]*>/g, '');
        expect(tip).toContain('$' + monthly + '/mo');
    });

    it('BL-O214 multiple edits retain historical partial amounts and the latest future settings after reload', async () => {
        const paid = payment({ amount: 10.01, date: '2026-10-20', linkedSubscriptionDate: '2026-10-20' });
        boot(sub({ renewalDate: '2026-10-20', startDate: '2026-10-20' }), [paid]);
        await finance.updateSubscription('stream', { cost: 20 });
        deliver('subscriptions', [saved()]); render();
        await finance.updateSubscription('stream', { renewalDate: '2026-12-25', cost: 30 });
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, [paid], 2026, 9, [edited])).toMatchObject([{ remaining: 4.99, paidAmount: 10.01 }]);
        expect(subscriptionPaymentStatus(edited, [], 2026, 10, [edited])).toEqual([]);
        expect(subscriptionPaymentStatus(edited, [], 2026, 11, [edited])).toMatchObject([{ projectedDate: '2026-12-25', remaining: 30 }]);
    });
    it('BL-O214 protects all settled future dates regardless of transaction order', async () => {
        const paid = [payment({ id: 'later', linkedSubscriptionDate: '2026-12-20' }), payment()];
        boot(sub(), paid);
        await finance.updateSubscription('stream', { cost: 20, renewalDate: '2027-01-25' });
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, paid, 2026, 10, [edited])).toMatchObject([{ remaining: 0 }]);
        expect(subscriptionPaymentStatus(edited, paid, 2026, 11, [edited])).toMatchObject([{ remaining: 0 }]);
        expect(subscriptionPaymentStatus(edited, [], 2027, 0, [edited])).toMatchObject([{ projectedDate: '2027-01-25', remaining: 20 }]);
    });
    it('BL-O214 a legacy record without history preserves its current schedule on the first edit', async () => {
        const paid = payment({ date: '2026-10-20', linkedSubscriptionDate: '2026-10-20' });
        const original = sub({ renewalDate: '2026-10-20' }); delete original.startDate;
        boot(original, [paid]);
        await finance.updateSubscription('stream', { cost: 20, frequency: 'Yearly', renewalDate: '2027-01-25' });
        const edited = saved();
        expect(subscriptionPaymentStatus(edited, [paid], 2026, 9, [edited])).toMatchObject([{ projectedDate: '2026-10-20', remaining: 0 }]);
        expect(subscriptionPaymentStatus(edited, [], 2026, 8, [edited])).toMatchObject([{ projectedDate: '2026-09-20', remaining: 15 }]);
    });
    it('BL-O215 the shared picker rule normalizes names and falls back when the bill month has no imported row', () => {
        expect(subscriptionPaymentCategory(sub(), [{ category: ' STREAM ' }])).toBe('Stream');
        expect(subscriptionPaymentCategory(sub(), dashboardBudgets([{ category: 'Stream', month: '2026-10' }], [], '2026-11', '2026-11'))).toBe('Entertainment');
    });
    it('BL-O216 skipping a newer occurrence dismisses only that date after reload', async () => {
        boot(sub({ startDate: '2026-10-26', renewalDate: '2026-10-26', frequency: 'Weekly', autoPayEnabled: true }));
        await offers(); await finance.ignoreRecurringTransaction('stream', '2026-11-02');
        const edited = saved(); runner.slots.forEach(slot => slot.cleanup?.()); runner.slots = []; io.listeners = [];
        boot(edited);
        expect((await offers()).map(row => row.date)).toEqual(['2026-10-26']);
    });
    it('BL-O216 simultaneous confirmations use one transaction identity and paid occurrences are no longer offered', async () => {
        boot(sub({ startDate: '2026-11-02', renewalDate: '2026-11-02', autoPayEnabled: true }));
        await offers();
        await Promise.all([finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer), finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer)]);
        const rows = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([,value]) => value);
        expect(rows).toMatchObject([{ amount: 15, id: 'subscription_stream_2026-11-02' }]);
        deliver('transactions', rows); render(); expect(await offers()).toHaveLength(0);
    });
    it('BL-O216 correcting and deleting earlier payments cannot make a top-up overwrite an existing top-up', async () => {
        // The original was corrected to 4.99, then an earlier top-up was deleted.
        // The surviving top-up was generated when two payments totalled 10.00.
        boot(sub({ cost: 15.01, startDate: '2026-11-02', renewalDate: '2026-11-02', autoPayEnabled: true }), [
            payment({ id: 'original', amount: 4.99, date: '2026-11-02', linkedSubscriptionDate: '2026-11-02' }),
            payment({ id: 'subscription_stream_2026-11-02_2_1000', amount: 5.01, date: '2026-11-02', linkedSubscriptionDate: '2026-11-02' })
        ]);
        expect(await offers()).toMatchObject([{ remaining: 5.01 }]);
        await finance.confirmRecurringTransaction('stream', '2026-11-02', checkingPayer);
        const rows = [...io.records.entries()].filter(([key]) => key.startsWith(path('transactions/'))).map(([,value]) => value);
        expect(rows).toHaveLength(3);
        deliver('transactions', rows); render(); expect(await offers()).toHaveLength(0);
    });
});
