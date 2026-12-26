import { runTransaction as firestoreRunTransaction, waitForPendingWrites, type Firestore, type Transaction } from 'firebase/firestore';

/**
 * BL-O448: a balance typed by a person includes the payments saved before it.
 *
 * The server counts a payment some seconds after it was saved. A number typed
 * in between got that payment one more time. So a typed balance is saved only
 * when no payment can still change this balance. If one is waiting, the app
 * waits until it is counted, and then the person reviews the new balance.
 */

const open = new Set<Promise<unknown>>();
/** The newest typed balance of each debt and account. A person can close the form and type again during a wait. */
const newest = new Map<string, object>();

/** Firestore's runTransaction, remembered until the server has answered. */
export function runTransaction<T>(db: Firestore, update: (tx: Transaction) => Promise<T>): Promise<T> {
    const running = firestoreRunTransaction(db, update);
    const forget = () => { open.delete(running); };
    open.add(running);
    running.then(forget, forget);
    return running;
}

const after = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** Every earlier save of this browser has reached the server. */
async function earlierSavesSent(db: Firestore, limitMs: number): Promise<void> {
    await Promise.race([
        Promise.all([
            waitForPendingWrites(db),
            Promise.all([...open]).catch(() => { throw new Error('An earlier save failed. This balance was not saved. Look at that save first, then try again.'); }),
        ]),
        after(limitMs).then(() => { throw new Error('Some earlier changes are not sent yet. This balance was not saved. Check your connection and try again.'); }),
    ]);
}

async function waitingPayments(kind: 'debts' | 'accounts', id: string, timeout: number): Promise<{ saved: number; deleted: number }> {
    try {
        const { httpsCallable } = await import('firebase/functions');
        const { functions } = await import('../config/firebase');
        return (await httpsCallable<object, { saved: number; deleted: number }>(functions, 'waitingPayments', { timeout })({ kind, id })).data;
    } catch {
        throw new Error('The app could not check for payments that are still being counted. This balance was not saved. Check your connection and try again.');
    }
}

/** Resolves when a typed balance can be saved. Rejects with words for the person when it cannot. */
export async function readyForTypedBalance(db: Firestore, kind: 'debts' | 'accounts', id: string,
    { sendMs = 10_000, countMs = 20_000, pauseMs = 2_000 } = {}): Promise<void> {
    const turn = {};
    newest.set(`${kind}/${id}`, turn);
    await earlierSavesSent(db, sendMs);
    const end = Date.now() + countMs;
    const ask = () => waitingPayments(kind, id, Math.max(1000, end - Date.now()));
    let waiting = await ask();
    while ((waiting.saved || waiting.deleted) && Date.now() < end) {
        await after(pauseMs);
        const now = await ask();
        // The person typed before this payment was counted. They must see the new balance first, also when
        // a purchase in the same seconds brought it back to the number that the form loaded.
        if (now.saved < waiting.saved || now.deleted < waiting.deleted) {
            throw new Error('A payment was just counted. This balance was not saved. Cancel and reopen the editor to review it.');
        }
        waiting = now;
    }
    if (newest.get(`${kind}/${id}`) !== turn) throw new Error('A newer balance was typed. The earlier one was not saved.');
    // A deleted payment has no time, so it cannot hold the balance for ever.
    if (waiting.saved) throw new Error('A payment is still being counted. This balance was not saved. Try again in a minute.');
}
