import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";
import { FUNCTIONS_REGION } from "./genai";

/**
 * Wipe everything under users/{uid}, plus the user's uploads.
 *
 * Shared by both destructive paths below so they cannot drift apart — which is
 * exactly how BL-O68 happened: a second, client-side wipe listed collections by
 * hand, and the list went stale.
 *
 * `recursiveDelete` is the important part. The client SDK cannot delete a
 * subcollection by deleting its parent, so a client-side wipe always strands
 * `debts/{id}/bnpl_plans/{id}`. This walks the whole tree.
 *
 * A server-only reset watermark survives outside the erased finance subtree.
 * Pending trigger deliveries read it transactionally and cannot recreate money
 * or receipts after the sweep. It contains only lifecycle metadata, no finances.
 */
async function wipeUserData(uid: string): Promise<void> {
    const db = admin.firestore();
    const lifecycle = db.doc(`_accountLifecycle/${uid}`);
    const operationId = randomUUID();
    await db.runTransaction(async transaction => {
        const state = (await transaction.get(lifecycle)).data();
        if (state?.operationId && state.leaseUntil > Date.now()) {
            throw new HttpsError('aborted', 'A data reset is already running. Wait for it to finish.');
        }
        transaction.set(lifecycle, { clearing: true, clearedThrough: FieldValue.serverTimestamp(), operationId, leaseUntil: Date.now() + 600000 });
    });
    try {
    await db.recursiveDelete(db.collection("users").doc(uid));

    try {
        await admin.storage().bucket().deleteFiles({ prefix: `user-uploads/${uid}/` });
    } catch (err) {
        // Storage cleanup is best-effort — never strand the wipe on it.
        console.warn(`[wipeUserData] Storage cleanup failed for ${uid}`, err);
    }
    await lifecycle.update({ clearing: false, operationId: FieldValue.delete(), leaseUntil: FieldValue.delete() });
    } catch (error) {
        // Keep finance writes blocked after a partial sweep, but permit a retry.
        await lifecycle.update({ operationId: FieldValue.delete(), leaseUntil: FieldValue.delete() });
        throw error;
    }
}

/**
 * Full account deletion (Phase 2 roadmap: right-to-erasure).
 *
 * Order matters:
 *   1. Firestore — recursiveDelete wipes the whole users/{uid} tree including
 *      nested subcollections (bnpl_plans, snapshots, settings, usage…), which
 *      the client SDK cannot do reliably.
 *   2. Storage — the user's upload folder (best-effort; missing folder is fine).
 *   3. Auth — the user record last, so a failure above leaves a re-runnable
 *      state instead of an orphaned, owner-less data tree.
 */
export const deleteMyAccount = onCall(
    { region: FUNCTIONS_REGION, timeoutSeconds: 300 },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError("unauthenticated", "You must be signed in.");
        }
        const uid = request.auth.uid;
        console.log(`[deleteMyAccount] Deleting all data for ${uid}`);

        await wipeUserData(uid);

        await admin.auth().deleteUser(uid);
        console.log(`[deleteMyAccount] Completed for ${uid}`);
        return { ok: true };
    }
);

/**
 * "Clear all data" — same wipe, but the sign-in survives (BL-O68).
 *
 * WHY THIS EXISTS RATHER THAN REUSING deleteMyAccount
 * The ledger's suggested fix was to point the Settings button at
 * `deleteMyAccount`. That would delete the Auth user too, locking the user out
 * of an account they asked to *reset*. "Start over" and "erase me" are
 * different intentions and need different endpoints. The only difference is the
 * final `admin.auth().deleteUser` call, which this deliberately omits.
 *
 * WHAT IT REPLACES
 * `Settings.tsx` looped over a hardcoded list of eight collections with the
 * client SDK. It missed five that exist (`loanAllocations`, `monthlyClosures`,
 * `snapshots`, `usage`, `pushSubs`) and could not touch BNPL plans at all,
 * because a client `deleteDoc` on a parent leaves its subcollections behind.
 * It then announced "✅ All data deleted!" and sent the user to onboarding,
 * where the surviving `monthlyClosures` re-locked months immediately and the
 * orphaned plans reattached to any debt that reused an id.
 *
 * Nothing is recreated afterwards. The settings doc goes with everything else,
 * and FinanceContext's listener maps a missing settings doc to
 * `onboardingCompleted = false`, so the app routes to onboarding on its own.
 */
export const clearMyData = onCall(
    { region: FUNCTIONS_REGION, timeoutSeconds: 300 },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError("unauthenticated", "You must be signed in.");
        }
        const uid = request.auth.uid;
        console.log(`[clearMyData] Clearing all data for ${uid} (account retained)`);

        await wipeUserData(uid);

        console.log(`[clearMyData] Completed for ${uid}`);
        return { ok: true };
    }
);
