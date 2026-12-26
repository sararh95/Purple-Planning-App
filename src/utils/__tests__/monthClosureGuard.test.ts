import type { Firestore } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeMonthCommand } from '../../services/monthClosure';
import type { MonthlyClosure } from '../../types';

const uid = 'month-close-user';
const commandId = 'close-command';
const monthPath = (id: string) => `users/${uid}/monthlyClosures/${id}`;
const receiptPath = `users/${uid}/monthCloseCommands/${commandId}`;
const db = {} as Firestore;

const { documents, tx } = vi.hoisted(() => {
    const documents = new Map<string, object>();
    return {
        documents,
        tx: {
            get: vi.fn(async (path: string) => {
                const data = documents.get(path);
                return { exists: () => data !== undefined, data: () => data };
            }),
            set: vi.fn(),
            update: vi.fn(),
        },
    };
});

vi.mock('firebase/firestore', () => ({
    doc: (_db: Firestore, ...path: string[]) => path.join('/'),
    runTransaction: (_db: Firestore, run: (transaction: typeof tx) => Promise<void>) => run(tx),
}));

function closureFor(id: string): MonthlyClosure {
    return {
        id,
        status: 'finalized',
        isClosed: true,
        dateClosed: new Date().toISOString(),
        selectedAction: 'rollover',
        totalSpend: 0,
        totalLimit: 50,
        surplus: 50,
    };
}

function close(closure: MonthlyClosure) {
    return finalizeMonthCommand(db, uid, closure, commandId);
}

function expectNoWrites() {
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
}

describe('month close date rule', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 15, 12));
        vi.clearAllMocks();
        documents.clear();
    });

    afterEach(() => vi.useRealTimers());

    it('refuses to close a current-month draft without writing', async () => {
        const closure = closureFor('2026-12');
        documents.set(monthPath(closure.id), { ...closure, status: 'draft', isClosed: false });

        await expect(close(closure)).rejects.toHaveProperty('message', 'You can close December 2026 from January 1, 2027.');
        expectNoWrites();
    });

    it('refuses to close a future month without writing', async () => {
        await expect(close(closureFor('2027-02'))).rejects.toHaveProperty('message', 'You can close February 2027 from March 1, 2027.');
        expectNoWrites();
    });

    it('refuses to close a month at 23:59 local time on its last day', async () => {
        vi.setSystemTime(new Date(2026, 11, 31, 23, 59));
        await expect(close(closureFor('2026-12'))).rejects.toHaveProperty('message', 'You can close December 2026 from January 1, 2027.');
        expectNoWrites();
    });

    it.each([
        ['past month', '2026-11', new Date(2026, 11, 15, 12)],
        ['the first minute of the next month in local time', '2026-12', new Date(2027, 0, 1)],
    ] as const)('writes the closure and receipt for %s', async (_case, id, now) => {
        vi.setSystemTime(now);
        await expect(close(closureFor(id))).resolves.toBeUndefined();
        expect(tx.set).toHaveBeenCalledWith(monthPath(id), expect.objectContaining({ id, status: 'finalized', carryAmount: 50 }));
        expect(tx.set).toHaveBeenCalledWith(receiptPath, expect.objectContaining({ month: id }));
    });

    it('records only the receipt when a finalized current month has the same carry', async () => {
        const closure = closureFor('2026-12');
        documents.set(monthPath(closure.id), { ...closure, effectsVersion: 1, carryAmount: 50 });

        await expect(close(closure)).resolves.toBeUndefined();
        expect(tx.set).toHaveBeenCalledExactlyOnceWith(receiptPath, expect.objectContaining({ month: closure.id }));
        expect(tx.update).not.toHaveBeenCalled();
    });

    it('records only the receipt when a finalized current month has the same goal allocation', async () => {
        const closure: MonthlyClosure = { ...closureFor('2026-12'), selectedAction: 'sinking_fund', targetGoalId: 'goal' };
        documents.set(monthPath(closure.id), {
            ...closure,
            effectsVersion: 1,
            carryAmount: 0,
            appliedGoal: { id: 'goal', amount: 50 },
        });

        await expect(close(closure)).resolves.toBeUndefined();
        expect(tx.set).toHaveBeenCalledExactlyOnceWith(receiptPath, expect.objectContaining({ month: closure.id }));
        expect(tx.update).not.toHaveBeenCalled();
    });

    describe('after the goal of an earlier close was deleted (BL-O170)', () => {
        const goalPath = (id: string) => `users/${uid}/goals/${id}`;
        const reopened = (id = '2026-11') => documents.set(monthPath(id), { ...closureFor(id), status: 'draft', isClosed: false, effectsVersion: 1,
            selectedAction: 'sinking_fund', targetGoalId: 'gone', carryAmount: 0, appliedGoal: { id: 'gone', amount: 50 } });

        it('closes with another action', async () => {
            reopened();
            await expect(close(closureFor('2026-11'))).resolves.toBeUndefined();
            expect(tx.update).not.toHaveBeenCalled();
            expect(tx.set).toHaveBeenCalledWith(monthPath('2026-11'), expect.objectContaining({ appliedGoal: null, carryAmount: 50 }));
        });
        it('closes with another goal', async () => {
            reopened(); documents.set(goalPath('house'), { savedAmount: 10 });
            await expect(close({ ...closureFor('2026-11'), selectedAction: 'sinking_fund', targetGoalId: 'house' })).resolves.toBeUndefined();
            expect(tx.update).toHaveBeenCalledExactlyOnceWith(goalPath('house'), { savedAmount: 60 });
        });
        it('still refuses the deleted goal itself', async () => {
            reopened();
            await expect(close({ ...closureFor('2026-11'), selectedAction: 'sinking_fund', targetGoalId: 'gone' })).rejects.toThrow('An allocated goal no longer exists.');
            expectNoWrites();
        });
    });

    it('requires reopening a finalized current month before changing its action', async () => {
        const closure = closureFor('2026-12');
        documents.set(monthPath(closure.id), { ...closure, effectsVersion: 1, carryAmount: 50 });

        await expect(close({ ...closure, selectedAction: 'deduct' })).rejects.toHaveProperty('message',
            'This month is already closed. Reopen it before changing its action.');
        expectNoWrites();
    });

    it('keeps the already-closed refusal for a statusless closure without recorded effects', async () => {
        const closure = closureFor('2026-12');
        documents.set(monthPath(closure.id), {
            id: closure.id, isClosed: true, selectedAction: 'rollover', totalSpend: 0, totalLimit: 50, surplus: 50,
        });

        await expect(close(closure)).rejects.toHaveProperty('message',
            'This month is already closed. Reopen it before changing its action.');
        expectNoWrites();
    });

    it('keeps the receipt requirement when funding a goal from a reopened legacy month', async () => {
        const closure = closureFor('2026-11');
        documents.set(monthPath(closure.id), { ...closure, status: 'draft', isClosed: false, legacyEffectsUntracked: true });

        await expect(close({ ...closure, selectedAction: 'sinking_fund', targetGoalId: 'goal' })).rejects.toHaveProperty('message',
            'This older closure has no allocation receipt. Its goal funding cannot be safely applied again.');
        expectNoWrites();
    });

    it('keeps input validation for a malformed month ID', async () => {
        await expect(close(closureFor('2026-13'))).rejects.toHaveProperty('message', 'Check the month, amount and selected goal.');
        expect(tx.get).not.toHaveBeenCalled();
        expectNoWrites();
    });

    it('replays a matching receipt for a current-month close without writing again', async () => {
        const closure = closureFor('2026-12');
        documents.set(receiptPath, {
            month: closure.id,
            intent: JSON.stringify([closure.id, 'rollover', { appliedGoal: null, carryAmount: 50 }, 0, 5000]),
        });

        await expect(close(closure)).resolves.toBeUndefined();
        expectNoWrites();
    });
});
