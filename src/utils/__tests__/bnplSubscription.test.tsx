import React, { useEffect } from 'react';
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
    const useCallback = (callback: unknown, deps?: unknown[]) => useMemo(() => callback, deps);
    const useEffect = (effect: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (changed(s.deps, deps)) {
            s.deps = deps;
            runner.effects.push(() => { s.cleanup?.(); s.cleanup = effect(); });
        }
    };
    const hooks = { useState, useMemo, useCallback, useEffect };
    return { ...actual, ...hooks, default: { ...actual, ...hooks } };
});

type Listener = { path: string; next: (snapshot: any) => void; error: () => void; unsubscribe: ReturnType<typeof vi.fn> };
const io = vi.hoisted(() => ({ uid: 'qa-a' as string | null, listeners: [] as Listener[] }));
vi.mock('../../config/firebase', () => ({ db: {} }));
// Deliberately return a fresh auth object on each render, even for the same UID.
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: io.uid ? { uid: io.uid } : null }) }));
vi.mock('firebase/firestore', async original => ({
    ...await original<typeof import('firebase/firestore')>(),
    doc: (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }),
    collection: (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }),
    collectionGroup: (_db: unknown, name: string) => ({ path: name }),
    query: (ref: unknown) => ref,
    onSnapshot: (ref: { path: string }, _options: unknown, next: Listener['next'], error: Listener['error']) => {
        const unsubscribe = vi.fn();
        io.listeners.push({ path: ref.path, next, error, unsubscribe });
        return unsubscribe;
    },
}));
import { FinanceProvider, useFinance } from '../../context/FinanceContext';

let finance: ReturnType<typeof useFinance>;
let seen: unknown[];
function Probe() {
    finance = useFinance();
    const { subscribeToBNPLPlans } = finance;
    useEffect(() => subscribeToBNPLPlans('afterpay', (plans, ready, failed) => {
        seen.push({ plans, ready, failed });
    }), [subscribeToBNPLPlans]);
    return null;
}
function render() {
    runner.index = 0;
    renderToStaticMarkup(<FinanceProvider><Probe /></FinanceProvider>);
    runner.effects.splice(0).forEach(effect => effect());
}
const providerListeners = () => io.listeners.filter(row => row.path.endsWith('/debts/afterpay/bnpl_plans'));
const snapshot = (fromCache = false) => ({ docs: [], empty: true, metadata: { fromCache, hasPendingWrites: false } });

beforeEach(() => {
    runner.slots = []; runner.index = 0; runner.effects = [];
    io.uid = 'qa-a'; io.listeners = []; seen = [];
    vi.stubGlobal('localStorage', { getItem: () => null });
});
afterEach(() => {
    runner.slots.forEach(slot => slot.cleanup?.());
    vi.unstubAllGlobals();
});

describe('BL-O198 provider-plan subscription lifetime', () => {
    it('opens one provider listener across unrelated finance context updates', () => {
        render();
        expect(providerListeners()).toHaveLength(1);
        io.listeners.find(row => row.path === 'users/qa-a/accounts')!.next({
            ...snapshot(), empty: false,
            docs: [{ id: 'checking', data: () => ({ name: 'QA Checking', type: 'checking', balance: 100 }) }],
        });
        render();
        expect(finance.accounts.map(row => row.id)).toEqual(['checking']);
        expect(providerListeners()).toHaveLength(1);
        expect(providerListeners()[0].unsubscribe).not.toHaveBeenCalled();
    });

    it('replaces the listener for a different UID and closes it on sign-out', () => {
        render();
        const first = providerListeners()[0];
        io.uid = 'qa-b'; render();
        expect(first.unsubscribe).toHaveBeenCalledOnce();
        const second = providerListeners()[1];
        expect(second.path).toBe('users/qa-b/debts/afterpay/bnpl_plans');
        first.next(snapshot()); first.error();
        expect(seen).toEqual([]);
        second.next(snapshot());
        expect(seen).toEqual([{ plans: [], ready: true, failed: undefined }]);
        io.uid = null; render();
        expect(second.unsubscribe).toHaveBeenCalledOnce();
        expect(providerListeners()).toHaveLength(2);
        second.next(snapshot()); second.error();
        expect(seen).toHaveLength(1);
    });
});
