import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { FUNCTIONS_REGION } from "./genai";

/**
 * ─── BL-O107 DATA REPAIR ─────────────────────────────────────────────────────
 *
 * The fix in `triggers.ts` stops the bleeding; it does not undo it. Until that
 * landed, every income row `addLoanAllocation` generated — one per month of an
 * allocation, each carrying `linkedDebtId` — was read by the cascade as a
 * repayment and subtracted from the loan. So a loan that had a disbursement
 * spread across N months reads N × monthlyAmount lower than it should.
 *
 * The arithmetic is exact rather than estimated, because the cascade's effect
 * was symmetric: a create subtracted the amount, a delete added it back, an
 * update applied the difference. The net effect of a row that still exists is
 * therefore exactly minus its current amount, and rows that were deleted along
 * the way already cancelled themselves out. Summing what is on the books today
 * is the whole correction — no history replay needed.
 *
 * **Dry run by default.** This changes a money figure the user has been looking
 * at, so it reports first and only writes when explicitly told to. Applying it
 * records which transaction ids were counted in
 * `users/{uid}/maintenance/loanAllocationRepair`, so a second run corrects only
 * what it has not already corrected — running it twice cannot double-credit.
 *
 * That marker deliberately lives in its own collection rather than on the debt:
 * `debtSchema` would strip an unknown field the next time the client saved the
 * whole document (MonthEndWizard does exactly that), silently losing the record
 * of what had been repaired.
 */

const MARKER_PATH = (uid: string) => `users/${uid}/maintenance/loanAllocationRepair`;

export interface LoanDriftRow {
    debtId: string;
    name: string;
    currentBalance: number;
    understatedBy: number;
    transactionCount: number;
}

export interface LoanDriftReport {
    applied: boolean;
    totalUnderstated: number;
    debts: LoanDriftRow[];
    alreadyRepairedCount: number;
}

/**
 * Work out — and optionally correct — how far each allocated loan has been
 * written down by its own disbursement income.
 *
 * Exported plainly so the emulator suite can drive it, exactly as
 * `reconcileBudgetsForUser` and `refreshBnplMinimumsForUser` are.
 */
export async function auditLoanAllocationDrift(
    db: admin.firestore.Firestore,
    uid: string,
    apply = false
): Promise<LoanDriftReport> {
    // Historical eligibility is not proven, and correction/marker writes are
    // not atomic. Keep inspection available; reject before any reads or writes.
    if (apply) {
        throw new HttpsError("failed-precondition", "Loan repair is paused. No records were changed.");
    }
    const [allocSnap, markerSnap] = await Promise.all([
        db.collection(`users/${uid}/loanAllocations`).get(),
        db.doc(MARKER_PATH(uid)).get()
    ]);

    // No allocations means no drift from this cause, whatever else is going on.
    const allocatedDebtIds = new Set(
        allocSnap.docs.map(d => d.data()?.debtId).filter((id): id is string => !!id)
    );
    const alreadyRepaired: string[] = markerSnap.exists
        ? (markerSnap.data()?.repairedTxIds ?? [])
        : [];
    const repairedSet = new Set(alreadyRepaired);

    if (allocatedDebtIds.size === 0) {
        return { applied: false, totalUnderstated: 0, debts: [], alreadyRepairedCount: repairedSet.size };
    }

    // The affected rows are exactly the ones the cascade misread: income
    // carrying a link to one of the allocated debts. Same predicate the
    // Deferred Funds widget uses to find this money on the client.
    const txSnap = await db.collection(`users/${uid}/transactions`).where("type", "==", "income").get();

    const byDebt = new Map<string, { amount: number; txIds: string[] }>();
    for (const doc of txSnap.docs) {
        const t = doc.data();
        const debtId = t?.linkedDebtId;
        if (!debtId || !allocatedDebtIds.has(debtId)) continue;
        if (repairedSet.has(doc.id)) continue;

        const entry = byDebt.get(debtId) ?? { amount: 0, txIds: [] };
        entry.amount += Number(t.amount) || 0;
        entry.txIds.push(doc.id);
        byDebt.set(debtId, entry);
    }

    const rows: LoanDriftRow[] = [];
    const countedTxIds: string[] = [];

    for (const [debtId, entry] of byDebt) {
        const debtDoc = await db.doc(`users/${uid}/debts/${debtId}`).get();
        if (!debtDoc.exists) continue; // allocation pointing at a deleted debt

        const debt = debtDoc.data()!;
        rows.push({
            debtId,
            name: debt.name || "(unnamed loan)",
            currentBalance: Number(debt.balance) || 0,
            understatedBy: Math.round(entry.amount * 100) / 100,
            transactionCount: entry.txIds.length
        });

        if (apply) {
            await debtDoc.ref.update({
                balance: (Number(debt.balance) || 0) + entry.amount,
                lastSystemUpdate: new Date()
            });
            countedTxIds.push(...entry.txIds);
        }
    }

    if (apply && countedTxIds.length > 0) {
        await db.doc(MARKER_PATH(uid)).set(
            {
                repairedTxIds: admin.firestore.FieldValue.arrayUnion(...countedTxIds),
                lastAppliedAt: new Date()
            },
            { merge: true }
        );
    }

    return {
        applied: apply,
        totalUnderstated: Math.round(rows.reduce((s, r) => s + r.understatedBy, 0) * 100) / 100,
        debts: rows,
        alreadyRepairedCount: repairedSet.size
    };
}

/**
 * Callable wrapper. Apply is temporarily rejected by the audit entry point;
 * dry runs remain available and are estimates, not verified repair eligibility.
 */
export const reconcileLoanAllocations = onCall(
    { region: FUNCTIONS_REGION, cors: true },
    async (request) => {
        const uid = request.auth?.uid;
        if (!uid) {
            throw new HttpsError("unauthenticated", "Sign in required.");
        }
        const apply = request.data?.apply === true;
        return await auditLoanAllocationDrift(admin.firestore(), uid, apply);
    }
);
