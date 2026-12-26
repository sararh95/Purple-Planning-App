import type { Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteGoalCommand } from '../../services/goalDelete';

const store = vi.hoisted(() => ({ goal: undefined as object | undefined, deleted: vi.fn() }));
vi.mock('firebase/firestore', () => ({
    doc: (_db: Firestore, ...path: string[]) => path.join('/'),
    runTransaction: (_db: Firestore, run: (tx: object) => Promise<void>) => run({
        get: async () => ({ exists: () => store.goal !== undefined, data: () => store.goal }),
        delete: store.deleted,
    }),
}));
const remove = (confirmed: number) => deleteGoalCommand({} as Firestore, 'qa', 'trip', confirmed);

describe('deleting a goal (BL-O170)', () => {
    beforeEach(() => { store.goal = { savedAmount: 300.1 }; store.deleted.mockClear(); });

    it('deletes the goal that still holds the confirmed amount', async () => {
        await remove(300.1);
        expect(store.deleted).toHaveBeenCalledExactlyOnceWith('users/qa/goals/trip');
    });
    it('refuses when money was added after the question', async () => {
        store.goal = { savedAmount: 400.1 };
        await expect(remove(300.1)).rejects.toThrow('The saved amount changed. Nothing was deleted.');
        expect(store.deleted).not.toHaveBeenCalled();
    });
    it('can delete an old goal with no saved amount, and accepts one that is already gone', async () => {
        store.goal = {};
        await remove(undefined as unknown as number);
        expect(store.deleted).toHaveBeenCalledTimes(1);
        store.goal = undefined;
        await expect(remove(300.1)).resolves.toBeUndefined();
        expect(store.deleted).toHaveBeenCalledTimes(1);
    });
});
