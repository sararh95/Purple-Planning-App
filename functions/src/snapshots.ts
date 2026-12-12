import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { FUNCTIONS_REGION } from "./genai";

/**
 * Server-side snapshot restore (BL-O2).
 *
 * The client used to restore with a single WriteBatch, which hard-fails past
 * 500 writes — restore silently stopped working once an account grew. This
 * callable uses BulkWriter (no batch limit) and keeps the exact semantics the
 * client had:
 *   1. Ghost cleanup — delete docs that exist now but aren't in the snapshot.
 *   2. Restore every snapshot item with `_isRestore: true`, which the
 *      onTransactionWrite trigger recognizes: it skips the money cascade and
 *      cleans the flag (guarded by cascade-suite scenario 5).
 *   3. Settings merge (strategies + budgetActive only, like before).
 */

/**
 * ─── RESTORE KILL SWITCH ─────────────────────────────────────────────────────
 *
 * Off since 2026-08-19 at Sara's request. AUTHORITATIVE — the client hides the
 * button (src/config/features.ts), but this is what makes restore impossible.
 *
 * BL-O48 logged that restore skips BNPL plans. The deeper fault is that
 * snapshots never capture them: the client writes `debts` from context state,
 * and plans live in a `bnpl_plans` subcollection loaded separately, filtered to
 * `status == 'active'`. So they are absent from the snapshot entirely. Restoring
 * therefore rolls back the debt balance while leaving today's plans in place,
 * and `onBNPLPlanWrite` then recomputes the balance from those plans — landing
 * the account in a state that never existed. Half a restore is worse than none.
 *
 * Creating and deleting snapshots are untouched. To re-enable, fix the capture
 * side first (see src/config/features.ts for the full checklist), then set this
 * to `true` and redeploy.
 */
const SNAPSHOT_RESTORE_ENABLED = false;

const RESTORED_COLLECTIONS = [
    "transactions", "budgets", "goals", "accounts", "subscriptions",
    "debts", "incomeSources", "sinkingFunds", "loanAllocations"
] as const;

export const restoreSnapshotCall = onCall(
    { region: FUNCTIONS_REGION, timeoutSeconds: 540 },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError("unauthenticated", "You must be signed in.");
        }
        if (!SNAPSHOT_RESTORE_ENABLED) {
            throw new HttpsError(
                "failed-precondition",
                "Restoring a snapshot is switched off: it could not restore BNPL " +
                "plans, which left the account in a state that never existed. " +
                "Use the data export in Settings instead."
            );
        }

        const uid = request.auth.uid;
        const snapshotId = request.data?.snapshotId;
        if (typeof snapshotId !== "string" || !snapshotId) {
            throw new HttpsError("invalid-argument", "snapshotId is required.");
        }

        const db = admin.firestore();
        const snapDoc = await db.doc(`users/${uid}/snapshots/${snapshotId}`).get();
        if (!snapDoc.exists) {
            throw new HttpsError("not-found", "Snapshot not found.");
        }
        const data = snapDoc.data()!.data ?? {};

        const bulk = db.bulkWriter();
        let deletes = 0;
        let writes = 0;

        for (const name of RESTORED_COLLECTIONS) {
            const items: any[] = Array.isArray(data[name]) ? data[name] : [];
            const keepIds = new Set(items.map(i => String(i.id ?? i.category)));

            // 1. Ghost cleanup (ids only — no document payloads read)
            const current = await db.collection(`users/${uid}/${name}`).select().get();
            current.docs.forEach(d => {
                if (!keepIds.has(d.id)) {
                    bulk.delete(d.ref);
                    deletes++;
                }
            });

            // 2. Restore. BL-O49: `_isRestore` used to be stamped on EVERY collection,
            // but only `onTransactionWrite` reads it, and that trigger is bound to
            // users/{uid}/transactions/{id}. The other eight collections kept the field
            // permanently — nothing ever cleaned it — so restored documents stayed
            // marked forever and any later snapshot captured the stray field in its
            // payload. It is scoped to the one collection that has a cascade to
            // suppress; adding a trigger elsewhere means adding the flag back there
            // AND cleaning it, as onTransactionWrite does.
            const needsCascadeGuard = name === "transactions";
            items.forEach(item => {
                const id = String(item.id ?? item.category ?? "");
                if (!id) return;
                bulk.set(
                    db.doc(`users/${uid}/${name}/${id}`),
                    needsCascadeGuard ? { ...item, _isRestore: true } : item
                );
                writes++;
            });
        }

        // 3. Settings merge (same three fields the client restored)
        bulk.set(
            db.doc(`users/${uid}/settings/preferences`),
            {
                budgetStrategy: data.budgetStrategy || "",
                budgetActive: data.budgetActive || false,
                debtStrategy: data.debtStrategy || "avalanche"
            },
            { merge: true }
        );

        await bulk.close();
        console.log(`[restoreSnapshotCall] ${uid}: restored ${writes} docs, deleted ${deletes} ghosts (snapshot ${snapshotId})`);
        return { ok: true, restored: writes, deleted: deletes };
    }
);
