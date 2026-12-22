import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { FUNCTIONS_REGION } from "./genai";
import * as admin from "firebase-admin";
import { computeSpent, budgetAppliesToMonth } from "./budgetMatching";
import { pacificDateString, pacificMonthEnd } from "./bnplAggregation";

/**
 * Budget-spent reconciliation (BL-O3).
 *
 * The onTransactionWrite trigger incrementally maintains budget.spent. The
 * client used to ALSO recalculate it on every transaction snapshot — two
 * writers, write amplification, occasional flicker. The client recalc is
 * gone; this scheduled job replaces the two things only it provided:
 *   • drift healing (missed trigger events, pre-trigger historical data)
 *   • the monthly scope for GLOBAL budgets (no `month` field): triggers only
 *     increment, so without a recalc a global budget's spent accumulates
 *     forever instead of tracking the current month (the trap documented in
 *     BUG_LEDGER BL-O3).
 *
 * Matching mirrors the original client logic exactly: a transaction belongs
 * to a budget when its category OR description equals the budget category
 * (case-insensitive, trimmed); expenses add, income (refunds) subtracts.
 */
export async function reconcileBudgetsForUser(
    db: admin.firestore.Firestore,
    uid: string,
    now: Date = new Date()
): Promise<number> {
    const monthKey = pacificDateString(now).slice(0, 7);
    const start = `${monthKey}-01`;
    const end = pacificMonthEnd(now);

    // A recompute must read and write one consistent snapshot. A detached
    // query followed by a batch could overwrite a newer trigger contribution.
    const budgets = await db.collection(`users/${uid}/budgets`).get();
    let corrected = 0;
    for (let i = 0; i < budgets.docs.length; i += 450) {
        const refs = budgets.docs.slice(i, i + 450).map(doc => doc.ref);
        corrected += await db.runTransaction(async t => {
            const currentBudgets = await t.getAll(...refs);
            const transactions = await t.get(db.collection(`users/${uid}/transactions`)
                .where("date", ">=", start).where("date", "<=", end));
            const rows = transactions.docs.map(doc => doc.data());
            let changed = 0;
            for (const doc of currentBudgets) {
                if (!doc.exists) continue;
                const budget = doc.data()!;
                if (!budgetAppliesToMonth(budget, monthKey) || !budget.category) continue;
                const spent = computeSpent(rows, budget, monthKey);
                if (Math.abs((budget.spent || 0) - spent) <= 0.01) continue;
                t.update(doc.ref, { spent });
                changed++;
            }
            return changed;
        });
    }
    return corrected;
}

/** Nightly reconciliation across all users (03:10, after midnight rollover). */
export const reconcileBudgetsDaily = onSchedule(
    { schedule: "10 3 * * *", timeZone: "America/Los_Angeles", timeoutSeconds: 540 },
    async () => {
        const db = admin.firestore();
        // listDocuments includes "virtual" user docs that only have subcollections
        const userRefs = await db.collection("users").listDocuments();
        let total = 0;
        for (const ref of userRefs) {
            try {
                total += await reconcileBudgetsForUser(db, ref.id);
            } catch {
                console.error(`[reconcileBudgetsDaily] Failed for ${ref.id}`);
            }
        }
        console.log(`[reconcileBudgetsDaily] ${userRefs.length} users, ${total} budgets corrected`);
    }
);

/**
 * On-demand reconcile for the signed-in user.
 *
 * Needed because unifying the writers created a gap: `budget.spent` values
 * stored under the OLD rules are wrong, `Budget.tsx` now READS that field
 * instead of recomputing it, and the client-side `refreshBudgetSpend` that used
 * to heal on mount was retired as the third rule set (BL-O69). Without this,
 * the only correction is the 03:10 schedule — so a stale figure could sit on
 * screen all day with no way to fix it.
 *
 * This is the SAME `reconcileBudgetsForUser` the nightly job runs, so it cannot
 * reintroduce a competing rule — which was the whole point of BL-O42.
 */
export const reconcileMyBudgets = onCall(
    { region: FUNCTIONS_REGION, cors: true },
    async (request) => {
        const uid = request.auth?.uid;
        if (!uid) {
            throw new HttpsError("unauthenticated", "Sign in required.");
        }
        const corrected = await reconcileBudgetsForUser(admin.firestore(), uid);
        return { corrected };
    }
);
