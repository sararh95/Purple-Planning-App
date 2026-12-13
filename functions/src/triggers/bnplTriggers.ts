import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import { aggregateBnplPlans, decideBnplProviderRefresh } from "../bnplAggregation";

// Re-exported so existing importers — `test-cascade.cjs` requires it from the
// compiled `lib/triggers/bnplTriggers.js` — keep working unchanged. The
// implementation moved to `../bnplAggregation` so it can be unit-tested without
// the Cloud Functions runtime; see the note there.
export { aggregateBnplPlans };

/**
 * BL-O41: `minPayment` on a BNPL provider is the total falling due in the month
 * the aggregation last ran, and `onBNPLPlanWrite` only fires on a PLAN write. No
 * scheduled job recomputed it, so on the 1st of a new month every provider still
 * advertised last month's figure until somebody happened to edit a plan.
 *
 * That mattered because `debtCalculations` does not exclude BNPL debts: `:57`
 * sums `minPayment` across all debts for the total-minimums figure and `:177`
 * feeds it into the payoff simulation as `requiredMin`, so debt-free projections
 * were computed from a stale number. The calendar was unaffected — it reads the
 * installments directly — which is likely why nobody noticed.
 *
 * Exported plainly so the emulator cascade suite can drive it, exactly as
 * `reconcileBudgetsForUser` is.
 *
 * Only writes when a figure actually changed, so a quiet night costs reads only.
 */
export async function refreshBnplMinimumsForUser(
    db: admin.firestore.Firestore,
    uid: string,
    now: Date = new Date()
): Promise<number> {
    const debtsSnap = await db.collection(`users/${uid}/debts`).where("type", "==", "bnpl").get();
    let corrected = 0;

    for (const debtDoc of debtsSnap.docs) {
        // Every document, any status: the rule needs to know whether there are
        // any at all (BL-O141). It sums the active ones itself.
        const plansSnap = await debtDoc.ref.collection("bnpl_plans").get();
        const current = debtDoc.data();
        const { kind, write } = decideBnplProviderRefresh(current, plansSnap.docs.map(d => d.data()), now);
        if (!write) {
            if (kind === "mixed") {
                console.warn(`[refreshBnplMinimumsForUser] Debt ${debtDoc.id} has plan documents and an active embedded plan; left unchanged (BL-O141).`);
            }
            continue;
        }
        const { balance: totalBalance, minPayment: amountDueNow } = write;

        const balanceChanged = Math.abs((current.balance || 0) - totalBalance) > 0.005;
        const minChanged = Math.abs((current.minPayment || 0) - amountDueNow) > 0.005;
        if (!balanceChanged && !minChanged) continue;

        await debtDoc.ref.update({
            balance: totalBalance,
            minPayment: amountDueNow,
            lastSystemUpdate: now
        });
        corrected++;
    }

    return corrected;
}

// 2026-07: migrated v1 → v2 (firebase-functions v7); also moved the
// admin.firestore() handle inside the handler so module load order relative
// to admin.initializeApp() can never crash it.
// ⚠️ DEPLOY NOTE: if already deployed as 1st-gen, run
//   firebase functions:delete onBNPLPlanWrite
// once before deploying (gen upgrade in place is not allowed).

/**
 * Trigger: onBNPLPlanWrite
 * Listens to: users/{userId}/debts/{debtId}/bnpl_plans/{planId}
 * 
 * Logic:
 * 1. When a plan is Created, Updated, or Deleted.
 * 2. Fetch ALL plans for the parent Debt. A provider that still has an active
 *    embedded `bnplPlans` entry is left alone (BL-O141, `decideBnplProviderRefresh`).
 * 3. Sum the active plans' `remainingBalance` -> `totalBalance`.
 * 4. Sum every unpaid installment due on or before the end of this month ->
 *    `amountDueNow`. The question this comment used to leave open — "if it was
 *    due last month and unpaid, it's technically still due" — is answered:
 *    yes, and BL-O112 is what leaving it open cost.
 * 
 * Safety:
 * - Runs in a transactional environment (server-side).
 * - Prevents race conditions from concurrent client updates.
 */
export const onBNPLPlanWrite = onDocumentWritten(
    { document: 'users/{userId}/debts/{debtId}/bnpl_plans/{planId}', region: 'us-west2', retry: true },
    async (event) => {
        const { userId, debtId } = event.params;
        const db = admin.firestore();

        console.log(`[onBNPLPlanWrite] Triggered for Debt ${debtId}`);

        const debtRef = db.doc(`users/${userId}/debts/${debtId}`);
        const plansCollection = db.collection(`users/${userId}/debts/${debtId}/bnpl_plans`);

        try {
            await db.runTransaction(async (t) => {
                // 1. Get Parent Debt (Check existence)
                const debtDoc = await t.get(debtRef);
                if (!debtDoc.exists) {
                    console.log(`[onBNPLPlanWrite] Debt ${debtId} not found. Skipping.`);
                    return;
                }

                // 2. Fetch ALL Plans
                // query() is not available in admin SDK in exactly the same way inside transaction get()
                // But admin.firestore().collection().where().get() is standard.
                // Inside transaction: t.get(query)
                // BL-O141: every document, any status, so the shared rule can
                // tell the kinds of provider apart. It sums the active ones.
                const plansSnapshot = await t.get(plansCollection);

                // Shared with refreshBnplMinimumsForUser so the two paths cannot drift.
                // The written document counts even when this was its delete.
                const { kind, write } = decideBnplProviderRefresh(
                    debtDoc.data(),
                    plansSnapshot.docs.map(d => d.data()),
                    new Date(),
                    Boolean(event.data?.before?.exists || event.data?.after?.exists)
                );
                if (!write) {
                    if (kind === "mixed") {
                        console.warn(`[onBNPLPlanWrite] Debt ${debtId} has plan documents and an active embedded plan; left unchanged (BL-O141).`);
                    }
                    return;
                }
                const { balance: totalBalance, minPayment: amountDueNow } = write;

                // 3. Update Parent Debt
                // Atomic update of the calculated fields
                t.update(debtRef, {
                    balance: totalBalance,
                    minPayment: amountDueNow,
                    lastSystemUpdate: new Date()
                });

                console.log(`[onBNPLPlanWrite] Updated Debt ${debtId}: Balance=${totalBalance}, Min=${amountDueNow}`);
            });

        } catch (error) {
            console.error(`[onBNPLPlanWrite] Transaction failed for Debt ${debtId}`, error);
            throw error;
        }
    });

/**
 * Nightly BNPL refresh (BL-O41). Scheduled just before reconcileBudgetsDaily so
 * a provider's `minPayment` is right for the new month from the early hours of
 * the 1st, rather than staying on last month's figure until a plan is edited.
 *
 * Residual staleness is bounded and small: midnight to 03:00 local on the 1st.
 * Removing it entirely would mean deriving the value on read, which would change
 * `calculateTotalMinPayment` and the payoff simulation's signatures — a much
 * wider change for a few hours a month.
 */
export const refreshBnplMinimumsDaily = onSchedule(
    { schedule: "0 3 * * *", timeZone: "America/Los_Angeles", timeoutSeconds: 540 },
    async () => {
        const db = admin.firestore();
        const userRefs = await db.collection("users").listDocuments();
        let total = 0;
        for (const ref of userRefs) {
            try {
                total += await refreshBnplMinimumsForUser(db, ref.id);
            } catch (err) {
                // One user's bad data must not stop the sweep for everyone else.
                console.error(`[refreshBnplMinimumsDaily] Failed for ${ref.id}`, err);
            }
        }
        console.log(`[refreshBnplMinimumsDaily] Updated ${total} BNPL provider(s).`);
    }
);
