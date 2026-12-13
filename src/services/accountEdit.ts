import { doc, runTransaction, type Firestore } from 'firebase/firestore';
import { accountSchema } from '../schemas/finance.schemas';
import type { Account } from '../types';

const accountEditSchema = accountSchema.omit({ id: true }).partial();

/** Commit a typed balance and any other edited fields as a single write. */
export async function editAccountBalanceCommand(db: Firestore, uid: string, id: string,
    updates: Partial<Account>, expectedBalance: number | undefined): Promise<void> {
    const checked = accountEditSchema.safeParse(updates);
    if (!checked.success) throw new Error(`Invalid update data: ${checked.error.issues[0]?.message ?? 'Check the entered values'}`);
    if (checked.data.balance === undefined || expectedBalance === undefined || !Number.isFinite(expectedBalance)) {
        throw new Error('Reopen the editor before changing the balance.');
    }

    const patch = JSON.parse(JSON.stringify(checked.data));
    const expectedCents = Math.round(expectedBalance * 100);
    const accountRef = doc(db, 'users', uid, 'accounts', id);
    await runTransaction(db, async transaction => {
        const snapshot = await transaction.get(accountRef);
        if (!snapshot.exists()) throw new Error('This account no longer exists.');
        const storedBalance = snapshot.data().balance;
        const matchesInCents = typeof storedBalance === 'number' && Number.isFinite(expectedCents)
            && Math.round(storedBalance * 100) === expectedCents;
        if (storedBalance !== expectedBalance && !matchesInCents) {
            throw new Error('The balance changed. Cancel and reopen the editor to review it.');
        }
        transaction.update(accountRef, patch);
    });
}
