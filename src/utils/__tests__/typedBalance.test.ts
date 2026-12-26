import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';

/** BL-O448: a typed balance is saved only when no payment can still change this balance. */
const wire = vi.hoisted(() => ({
    queued: Promise.resolve() as Promise<void>, run: undefined as unknown as Promise<unknown>,
    answers: [] as ({ saved: number; deleted: number } | Error)[], asked: [] as unknown[], slowMs: 0,
}));
vi.mock('firebase/firestore', () => ({ waitForPendingWrites: () => wire.queued, runTransaction: () => wire.run }));
vi.mock('../../config/firebase', () => ({ functions: {} }));
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => {
    wire.asked.push([name, data]);
    const answer = wire.answers.length > 1 ? wire.answers.shift()! : wire.answers[0];
    if (wire.slowMs) await new Promise(next => setTimeout(next, wire.slowMs));
    if (answer instanceof Error) throw answer;
    return { data: answer };
} }));
import { readyForTypedBalance, runTransaction } from '../../services/typedBalance';

const db = {} as Firestore;
const ready = (sendMs = 1000) => readyForTypedBalance(db, 'debts', 'visa', { sendMs, countMs: 40, pauseMs: 5 });
const hold = () => { let release!: () => void; let refuse!: (reason: Error) => void; const promise = new Promise<void>((yes, no) => { release = yes; refuse = no; }); return { promise, release, refuse }; };
const settled = async (promise: Promise<unknown>) => { let done = false; promise.then(() => { done = true; }, () => { done = true; }); await new Promise(next => setTimeout(next, 20)); return done; };

describe('readyForTypedBalance (BL-O448)', () => {
    beforeEach(() => { wire.queued = Promise.resolve(); wire.answers = [{ saved: 0, deleted: 0 }]; wire.asked = []; wire.slowMs = 0; });

    it('asks once, for this balance, when nothing waits', async () => {
        await expect(ready()).resolves.toBeUndefined();
        expect(wire.asked).toEqual([['waitingPayments', { kind: 'debts', id: 'visa' }]]);
    });
    it('asks again until a payment or a delete is counted, and then lets the person review the balance', async () => {
        for (const waiting of [{ saved: 1, deleted: 0 }, { saved: 0, deleted: 1 }]) {
            wire.asked = []; wire.answers = [waiting, waiting, { saved: 0, deleted: 0 }];
            await expect(ready()).rejects.toThrow('A payment was just counted. This balance was not saved. Cancel and reopen the editor to review it.');
            expect(wire.asked).toHaveLength(3);
        }
    });
    it('refuses when a payment stays uncounted, and is not held for ever by a deleted one', async () => {
        wire.answers = [{ saved: 1, deleted: 0 }];
        await expect(ready()).rejects.toThrow('A payment is still being counted. This balance was not saved. Try again in a minute.');
        expect(wire.asked.length).toBeGreaterThan(1);
        wire.answers = [{ saved: 0, deleted: 1 }];
        await expect(ready()).resolves.toBeUndefined();
    });
    it('stops after the total time, also when each answer is slow', async () => {
        wire.answers = [{ saved: 1, deleted: 0 }]; wire.slowMs = 60;
        await expect(ready()).rejects.toThrow('A payment is still being counted.');
        expect(wire.asked).toHaveLength(1);
    });
    it('lets only the newest number of one balance through', async () => {
        wire.answers = [{ saved: 0, deleted: 1 }];
        // One after the other: two loads of the stand-in at the same moment would get the real library.
        const start = async (kind: 'debts' | 'accounts') => { const typed = readyForTypedBalance(db, kind, 'visa', { countMs: 200, pauseMs: 30 }); typed.catch(() => undefined); await new Promise(next => setTimeout(next, 10)); return { typed }; };
        const { typed: typo } = await start('debts'), { typed: other } = await start('accounts'), { typed: right } = await start('debts');
        await expect(typo).rejects.toThrow('A newer balance was typed. The earlier one was not saved.');
        await expect(Promise.all([other, right])).resolves.toBeDefined();
    });
    it('refuses when the server cannot be asked', async () => {
        wire.answers = [new Error('internal')];
        await expect(ready()).rejects.toThrow('The app could not check for payments that are still being counted. This balance was not saved.');
    });
    it('asks only after a queued payment and a running payment have arrived', async () => {
        const queued = hold(); wire.queued = queued.promise;
        const command = hold(); wire.run = command.promise;
        const payment = runTransaction(db, async () => undefined);
        const typed = ready();
        expect(await settled(typed)).toBe(false);
        queued.release();
        expect(await settled(typed)).toBe(false);
        expect(wire.asked).toEqual([]);
        command.release();
        await expect(typed).resolves.toBeUndefined();
        await payment;
    });
    it('refuses when an earlier save fails, and forgets that save', async () => {
        const command = hold(); wire.run = command.promise;
        const payment = runTransaction(db, async () => undefined).catch(() => undefined);
        const typed = ready();
        command.refuse(new Error('refused'));
        await expect(typed).rejects.toThrow('An earlier save failed. This balance was not saved.');
        await payment;
        expect(wire.asked).toEqual([]);
        await expect(ready()).resolves.toBeUndefined();
    });
    it('refuses after the limit when earlier saves do not arrive', async () => {
        wire.queued = hold().promise;
        await expect(ready(10)).rejects.toThrow('Some earlier changes are not sent yet. This balance was not saved.');
        expect(wire.asked).toEqual([]);
    });
});
