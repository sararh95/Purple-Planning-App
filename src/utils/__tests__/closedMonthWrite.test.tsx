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
const io = vi.hoisted(() => ({ uid: 'qa-a' as string | null, listeners: [] as Listener[], write: Promise.resolve() as Promise<void>, error: vi.fn(), loading: vi.fn(() => 'queued'), dismiss: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { error: io.error, loading: io.loading, dismiss: io.dismiss, success: vi.fn() } }));
vi.mock('../../config/firebase', () => ({ db: {} }));
// Deliberately return a fresh auth object on each render, even for the same UID.
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: io.uid ? { uid: io.uid } : null }) }));
vi.mock('firebase/firestore', async original => ({
    ...await original<typeof import('firebase/firestore')>(),
    setDoc: () => io.write,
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
function Probe() {
    finance = useFinance();
    return null;
}
function render() {
    runner.index = 0;
    renderToStaticMarkup(<FinanceProvider><Probe /></FinanceProvider>);
    runner.effects.splice(0).forEach(effect => effect());
}

beforeEach(() => {
    runner.slots = []; runner.index = 0; runner.effects = [];
    io.uid = 'qa-a'; io.listeners = [];
    io.error.mockClear(); io.loading.mockClear(); io.dismiss.mockClear();
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', { getItem: () => null });
});
afterEach(() => {
    runner.slots.forEach(slot => slot.cleanup?.());
    vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('BL-O218 delayed transaction refusal', () => {
    it('keeps an offline save pending and reports a later server refusal without success', async () => {
        let reject!: (error: unknown) => void;
        io.write = new Promise<void>((_resolve, no) => { reject = no; });
        render();
        let settled = false;
        const saving = finance.addTransaction({ date: '2026-07-15', amount: 50, type: 'expense',
            description: 'Synthetic queued expense', category: 'Food', isRecurring: false }).then(result => { settled = true; return result; });
        await vi.advanceTimersByTimeAsync(3000);
        expect(settled).toBe(false);
        expect(io.loading).toHaveBeenCalledWith('Waiting for server confirmation. Your change is not confirmed yet.');
        reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
        expect(await saving).toEqual({ ok: false, reason: 'write-failed' });
        expect(io.error).toHaveBeenCalledWith('The server refused this save. If the month is closed, reopen it and try again.');
        expect(io.dismiss).toHaveBeenCalledWith('queued');
    });
});
