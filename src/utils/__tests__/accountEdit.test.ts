import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../../types';

type AccountSnapshot = {
    docs: { id: string; data: () => Account }[];
    metadata: { fromCache: boolean };
};
type DocumentRef = { path: string };

const fixture = vi.hoisted(() => ({
    state: [] as unknown[],
    stateIndex: 0,
    effects: [] as (() => void)[],
    receiveAccounts: undefined as ((snapshot: AccountSnapshot) => void) | undefined,
    docs: new Map<string, Account>(),
    writes: vi.fn(),
    transactions: vi.fn(),
    error: vi.fn(),
    asked: vi.fn(),
}));

// Run the real provider with a client snapshot and a separate stored record.
// SSR provides context without starting a browser or connecting to Firebase.
vi.mock('react', async original => {
    const react = await original<typeof import('react')>();
    return {
        ...react,
        useState: (initial: unknown) => {
            const index = fixture.stateIndex++;
            if (!(index in fixture.state)) fixture.state[index] = initial;
            return [fixture.state[index], (next: unknown) => { fixture.state[index] = next; }];
        },
        useEffect: (effect: () => void) => { fixture.effects.push(effect); },
    };
});
vi.mock('../../config/firebase', () => ({ db: {}, functions: {} }));
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => {
    fixture.asked(name, data);
    return { data: { saved: 0, deleted: 0 } };
} }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { uid: 'alice' } }) }));
vi.mock('react-hot-toast', () => ({ default: { error: fixture.error } }));
vi.mock('firebase/firestore', async original => {
    const ref = (_db: unknown, ...segments: string[]): DocumentRef => ({ path: segments.join('/') });
    const update = ({ path }: DocumentRef, fields: Partial<Account>) => {
        const account = fixture.docs.get(path);
        if (!account) throw Object.assign(new Error('No document to update'), { code: 'not-found' });
        fixture.writes(path, fields);
        fixture.docs.set(path, { ...account, ...fields });
    };
    return {
        ...await original<typeof import('firebase/firestore')>(),
        doc: ref,
        collection: ref,
        collectionGroup: ref,
        query: (target: DocumentRef) => target,
        onSnapshot: (target: DocumentRef, _options: unknown, next: (snapshot: AccountSnapshot) => void) => {
            if (target.path === 'users/alice/accounts') fixture.receiveAccounts = next;
            return () => {};
        },
        waitForPendingWrites: async () => undefined,
        updateDoc: async (target: DocumentRef, fields: Partial<Account>) => update(target, fields),
        runTransaction: async (_db: unknown, command: (transaction: unknown) => Promise<void>) => {
            fixture.transactions();
            const pending: (() => void)[] = [];
            await command({
                get: async ({ path }: DocumentRef) => {
                    const value = fixture.docs.get(path);
                    return { exists: () => value !== undefined, data: () => value };
                },
                update: (target: DocumentRef, fields: Partial<Account>) => {
                    pending.push(() => update(target, fields));
                },
            });
            pending.forEach(write => write());
        },
    };
});

import { FinanceProvider, useFinance } from '../../context/FinanceContext';

const loaded: Account = { id: 'checking', name: 'Checking', type: 'checking', balance: 1000 };
const accountPath = 'users/alice/accounts/checking';
const refusal = 'The balance changed. Cancel and reopen the editor to review it.';

function renderFinance() {
    let finance!: ReturnType<typeof useFinance>;
    function Probe() {
        finance = useFinance();
        return null;
    }
    fixture.stateIndex = 0;
    renderToStaticMarkup(React.createElement(FinanceProvider, { children: React.createElement(Probe) }));
    return finance;
}

beforeEach(() => {
    vi.clearAllMocks();
    fixture.docs.clear();
    fixture.state = [];
    fixture.effects = [];
    fixture.receiveAccounts = undefined;
    renderFinance();
    fixture.effects.splice(0).forEach(effect => effect());
    fixture.receiveAccounts!({ docs: [{ id: loaded.id, data: () => loaded }], metadata: { fromCache: false } });
});

function saveBalance(balance: number, fields: Partial<Account> = {}) {
    // BASE ignores the balance the editor loaded. Calling the provider here
    // exercises its real unguarded write on BASE and the command on the fix.
    const updateAccount: (id: string, updates: Partial<Account>, expectedBalance: number) => Promise<boolean> =
        renderFinance().updateAccount;
    return updateAccount(loaded.id, { ...fields, balance }, loaded.balance);
}

describe('account edit balance transaction', () => {
    it('writes a typed balance when the stored balance matches in cents', async () => {
        fixture.docs.set(accountPath, { ...loaded, balance: 1000.004 });
        expect(await saveBalance(900)).toBe(true);
        expect(fixture.docs.get(accountPath)).toEqual({ ...loaded, balance: 900 });
        expect(fixture.writes).toHaveBeenCalledExactlyOnceWith(accountPath, { balance: 900 });
        expect(fixture.transactions).toHaveBeenCalledOnce();
        expect(fixture.asked, 'BL-O448: a typed balance asks for waiting payments first').toHaveBeenCalledExactlyOnceWith('waitingPayments', { kind: 'accounts', id: 'checking' });
    });

    it('does not wait for payments when the number did not change', async () => {
        fixture.docs.set(accountPath, loaded);
        expect(await saveBalance(1000, { name: 'Renamed' })).toBe(true);
        expect(fixture.docs.get(accountPath)).toEqual({ ...loaded, name: 'Renamed' });
        expect(fixture.asked).not.toHaveBeenCalled();
    });

    it('refuses a changed stored balance without writing any fields', async () => {
        const stored = { ...loaded, balance: 800 };
        fixture.docs.set(accountPath, stored);
        const saved = await saveBalance(900, { name: 'Renamed' });
        expect(fixture.docs.get(accountPath)).toEqual(stored);
        expect(saved).toBe(false);
        expect(fixture.error).toHaveBeenCalledWith(refusal);
        expect(fixture.writes).not.toHaveBeenCalled();
    });

    it('refuses a deleted account without recreating it', async () => {
        expect(await saveBalance(900)).toBe(false);
        expect(fixture.docs.has(accountPath)).toBe(false);
        expect(fixture.writes).not.toHaveBeenCalled();
    });
});
