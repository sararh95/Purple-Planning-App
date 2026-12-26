import { doc, runTransaction, type Firestore } from 'firebase/firestore';

const cents = (value: unknown) => Math.round((Number(value) || 0) * 100);

/**
 * Deletes a goal only while it still holds the amount the person was asked
 * about. A transaction needs the server, so an offline delete changes nothing
 * and the money stays reserved until the server has answered.
 */
export function deleteGoalCommand(db: Firestore, uid: string, id: string, confirmedAmount: number): Promise<void> {
    const ref = doc(db, 'users', uid, 'goals', id);
    return runTransaction(db, async tx => {
        const goal = await tx.get(ref);
        if (!goal.exists()) return;
        if (cents(goal.data().savedAmount) !== cents(confirmedAmount)) {
            throw new Error('The saved amount changed. Nothing was deleted. Read the question again.');
        }
        tx.delete(ref);
    });
}
