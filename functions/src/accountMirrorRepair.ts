import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { FUNCTIONS_REGION } from "./genai";
import { planAccountMirrorRepair, MirrorRepairPlan } from "./accountMirrorPlan";

/**
 * ─── ACCOUNT-MIRROR RETIREMENT ───────────────────────────────────────────────
 *
 * `DEBT_SPEC` Part 6 stage 4. Every credit card used to be saved twice — once as
 * an `accounts/{id}` document, once as a `debts/{id}` carrying `linkedAccountId`
 * — kept in step by best-effort companion writes. Stage 3 stopped new pairs
 * being made. This retires the ones already there.
 *
 * Per pair: re-point any transaction charged to the account at the debt instead,
 * clear the debt's `linkedAccountId`, then delete the account.
 *
 * **The Debt's balance is kept** when the two disagree (Sara's call,
 * 2026-08-25). It is the number on the Debt Manager, the payoff calculator and
 * every card screen; the account's copy is read only by net worth. The dry run
 * reports any pair that disagrees by more than a cent, so a difference is seen
 * before it is resolved rather than discovered afterwards.
 *
 * **Dry run by default**, like `reconcileLoanAllocations`, and for a stronger
 * reason: this one deletes documents. It reports first and writes only on
 * `{ apply: true }`, recording which accounts it retired in
 * `users/{uid}/maintenance/accountMirrorRepair` so a second run skips them
 * rather than trying to delete what is already gone.
 *
 * The planning half is `accountMirrorPlan.ts`, deliberately import-free so it is
 * unit-tested by the root CI jobs. A repair that deletes documents should not be
 * reachable only through an emulator.
 */

const MARKER_PATH = (uid: string) => `users/${uid}/maintenance/accountMirrorRepair`;

export interface MirrorRepairResult extends MirrorRepairPlan {
    applied: boolean;
    accountsRetired: number;
    alreadyRetiredCount: number;
}

const readAll = async (
    db: admin.firestore.Firestore,
    uid: string,
    name: string
): Promise<any[]> => {
    const snap = await db.collection(`users/${uid}/${name}`).get();
    return snap.docs.map(d => ({ ...d.data(), id: d.id }));
};

export async function auditAccountMirrors(
    db: admin.firestore.Firestore,
    uid: string,
    apply: boolean
): Promise<MirrorRepairResult> {
    // Unlinking and deletion cannot currently recover from interruption.
    // Guard the shared entry point so direct callers cannot bypass the pause.
    if (apply) {
        throw new HttpsError("failed-precondition", "Account mirror repair is paused. No records were changed.");
    }
    const markerSnap = await db.doc(MARKER_PATH(uid)).get();
    const alreadyRetired: string[] = markerSnap.exists
        ? (markerSnap.data()?.retiredAccountIds ?? [])
        : [];

    const [debts, accounts, transactions] = await Promise.all([
        readAll(db, uid, "debts"),
        readAll(db, uid, "accounts"),
        readAll(db, uid, "transactions")
    ]);

    const plan = planAccountMirrorRepair(debts, accounts, transactions, alreadyRetired);

    if (!apply) {
        return {
            ...plan,
            applied: false,
            accountsRetired: 0,
            alreadyRetiredCount: alreadyRetired.length
        };
    }

    const retired: string[] = [];

    for (const pair of plan.pairs) {
        // 1. Re-point the charges FIRST. If anything fails after this the
        //    transactions still name a live account, which is recoverable;
        //    deleting the account first would strand them.
        for (const txId of pair.transactionIds) {
            await db.doc(`users/${uid}/transactions/${txId}`).update({
                sourceDebtId: pair.debtId,
                sourceAccountId: admin.firestore.FieldValue.delete(),
                // THE IMPORTANT PART. This write would otherwise fire
                // `onTransactionWrite`, whose UPDATE path would see a new
                // `sourceDebtId` and add the charge to the debt — a charge the
                // debt ALREADY reflects, because the old mirror cascade applied
                // it when the transaction was first written. The result would be
                // every historical charge counted twice.
                //
                // `_isRestore` is the existing escape hatch for exactly this:
                // rewriting stored data without re-running the money math. The
                // trigger's restore guard skips the cascade and clears the flag,
                // and the clearing write is a no-op because nothing it compares
                // has changed.
                _isRestore: true
            });
        }

        // 2. The debt stops claiming an account. This also disarms `deleteDebt`,
        //    which deletes `accounts/{linkedAccountId}` alongside the debt
        //    (BL-O120) — with no link there is nothing for it to take down.
        await db.doc(`users/${uid}/debts/${pair.debtId}`).update({
            linkedAccountId: admin.firestore.FieldValue.delete(),
            lastSystemUpdate: new Date()
        });

        // 3. And the duplicate is gone. The debt's balance is untouched
        //    throughout — it is the copy that wins.
        await db.doc(`users/${uid}/accounts/${pair.accountId}`).delete();
        retired.push(pair.accountId);
    }

    // Stale links whose account no longer exists: nothing to delete or
    // re-point, just a claim to drop.
    for (const debtId of plan.orphanedDebtIds) {
        await db.doc(`users/${uid}/debts/${debtId}`).update({
            linkedAccountId: admin.firestore.FieldValue.delete(),
            lastSystemUpdate: new Date()
        });
    }

    if (retired.length > 0) {
        await db.doc(MARKER_PATH(uid)).set(
            {
                retiredAccountIds: admin.firestore.FieldValue.arrayUnion(...retired),
                lastAppliedAt: new Date()
            },
            { merge: true }
        );
    }

    return {
        ...plan,
        applied: true,
        accountsRetired: retired.length,
        alreadyRetiredCount: alreadyRetired.length
    };
}

/**
 * Callable wrapper. Apply is temporarily rejected; inspection remains available.
 */
export const reconcileAccountMirrors = onCall(
    { region: FUNCTIONS_REGION, cors: true },
    async (request) => {
        const uid = request.auth?.uid;
        if (!uid) {
            throw new HttpsError("unauthenticated", "Sign in required.");
        }
        const apply = request.data?.apply === true;
        return await auditAccountMirrors(admin.firestore(), uid, apply);
    }
);
