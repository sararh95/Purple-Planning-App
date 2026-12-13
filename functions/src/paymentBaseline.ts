import * as admin from "firebase-admin";
import { createHash } from "crypto";
import { financialRow } from "./triggers";
import { chargeContribution, debtContribution } from "./transactionContributions";

/**
 * ─── PAYMENT RECEIPT BASELINE (BL-O134) ──────────────────────────────────────
 *
 * `onTransactionWrite` keeps a server-owned receipt per transaction
 * (`users/{uid}/_paymentState/tx_{id}`) saying what that row has already done
 * to each balance. An edit or delete applies `new effects − receipt effects`.
 * A row with no receipt cannot be edited safely, so the trigger refuses it
 * ("Payment baseline required"). This module can backfill missing receipts for
 * transactions created before the receipt trigger's functions deploy started.
 *
 * What a receipt records is what the PREVIOUS trigger already applied, because
 * that is the money the new trigger must reverse on a later edit or delete.
 * The live functions are the 2026-09-02 deploy of `ed20de4` (PATCH_NOTES
 * deploy log; the 2026-09-11 deploy was hosting only, functions unchanged).
 * Cross-checked 2026-10-29: Sara's local functions/lib from that day is
 * byte-identical to a build of that source. Its rules are `legacyEffects`
 * below. Where they disagree with today's rules the row is listed under
 * `ruleDifferences` — the baseline still records the legacy figure, so a
 * delete puts back exactly what was taken.
 *
 * It never changes a balance, a budget, a plan or a transaction. It only
 * creates receipts that do not exist yet (`create`, not `set`): an existing
 * receipt is preserved and, if it disagrees with the row, reported. Drift it
 * notices is reported, never repaired.
 *
 * Dry run is the default. Apply writes from the dry run's own plan and checks,
 * per row inside a Firestore transaction, that the row and every target still
 * have the same version the plan was built from.
 */

type Row = admin.firestore.DocumentData;
type Effects = Record<string, number>;
type Snap = admin.firestore.DocumentSnapshot;
const cents = (amount: number = 0) => Math.round(amount * 100);
const PAYMENT_STATE = "_paymentState";
// Start of the functions deploy in Actions run 41000342334.
const PAYMENT_BASELINE_CUTOVER = admin.firestore.Timestamp.fromMillis(Date.parse("2026-10-30T04:03:28Z"));

function baselineCutover(db: admin.firestore.Firestore): admin.firestore.Timestamp {
    const override = process.env.PAYMENT_BASELINE_EMULATOR_CUTOVER;
    const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST ?? "";
    if (!override || !/^(?:localhost|127\.0\.0\.1|\[::1\]):\d+$/i.test(emulatorHost)) return PAYMENT_BASELINE_CUTOVER;

    // The initialized Firestore client's projectId getter is omitted from its public types.
    const { projectId } = db as admin.firestore.Firestore & { readonly projectId?: string };
    if (!projectId?.startsWith("demo-")) return PAYMENT_BASELINE_CUTOVER;

    const parts = /^(-?\d+):(\d{1,9})$/.exec(override);
    if (!parts) throw new Error("PAYMENT_BASELINE_EMULATOR_CUTOVER must be seconds:nanoseconds");
    return new admin.firestore.Timestamp(Number(parts[1]), Number(parts[2]));
}

function atOrAfterCutover(timestamp: admin.firestore.Timestamp, cutover: admin.firestore.Timestamp): boolean {
    return timestamp.seconds > cutover.seconds
        || (timestamp.seconds === cutover.seconds && timestamp.nanoseconds >= cutover.nanoseconds);
}

export interface BaselineEntry {
    transactionId: string;
    updateTime: admin.firestore.Timestamp;
    row: Row | null;
    effects: Effects;
    targetCreatedAt: Record<string, admin.firestore.Timestamp>;
}

export interface BaselineReport {
    userId: string;
    transactions: number;
    alreadyBaselined: number;
    afterCutoverWithoutReceipt: number;
    toCreate: number;
    created: number;
    applied: boolean;
    latestTransactionWrite: string | null;
    /** Rows whose receipt exists but no longer describes the row. Not touched. */
    receiptMismatches: { transactionId: string; reason: string }[];
    /** Rows where the old trigger's rule and today's rule disagree. */
    ruleDifferences: { transactionId: string; legacy: Effects; current: Effects | string }[];
    /** References to a debt/account/plan that does not exist (no effect recorded for it). */
    missingTargets: { transactionId: string; path: string }[];
    /** BNPL plans whose remainingBalance disagrees with totalAmount − linked payments. */
    bnplPlanDrift: { path: string; status: string | null; remainingBalance: number; expected: number }[];
    /** Floored-at-zero debts that payments reduce: an overpayment may have been dropped. */
    zeroFlooredDebts: { path: string; paidAgainst: number }[];
    /** Rows that changed between dry run and apply. Skipped; rerun picks them up. */
    changedSincePlan: string[];
    /** sha256 of every user document outside _paymentState, before and after. */
    fingerprintBefore: string;
    fingerprintAfter: string | null;
}

/** The live trigger's rules (ed20de4), as signed cents per path. */
export function legacyEffects(root: string, row: Row, debts: Map<string, Row>): Effects {
    const effects: Effects = {};
    const add = (path: string, amount: number) => { effects[path] = (effects[path] || 0) + amount; };
    // Old debtContribution: any expense's full amount, no principal split.
    const repayment = row.type === "expense" ? cents(row.amount || 0) : 0;
    if (row.linkedDebtId && repayment) {
        const debt = debts.get(row.linkedDebtId);
        if (debt) {
            if (debt.linkedAccountId) add(`${root}/accounts/${debt.linkedAccountId}`, repayment);
            if (debt.type !== "bnpl") add(`${root}/debts/${row.linkedDebtId}`, -repayment);
            if (row.linkedPlanId) add(`${root}/debts/${row.linkedDebtId}/bnpl_plans/${row.linkedPlanId}`, -repayment);
        }
    }
    if (row.sourceAccountId) {
        // Old handleSourceAccountUpdate: the raw amount, whatever the type.
        const outgoing = cents(row.amount || 0);
        add(`${root}/accounts/${row.sourceAccountId}`, -outgoing);
        for (const [id, debt] of debts) if (debt.linkedAccountId === row.sourceAccountId) add(`${root}/debts/${id}`, outgoing);
    }
    if (row.sourceDebtId) add(`${root}/debts/${row.sourceDebtId}`, cents(chargeContribution(row)));
    return effects;
}

/** Today's rules — the same arithmetic as `contributions` in triggers.ts. */
export function currentEffects(root: string, row: Row, debts: Map<string, Row>): Effects {
    const effects: Effects = {};
    const add = (path: string, amount: number) => { effects[path] = (effects[path] || 0) + amount; };
    const repayment = cents(debtContribution(row));
    if (row.linkedDebtId && repayment) {
        const debt = debts.get(row.linkedDebtId);
        if (debt) {
            if (debt.type !== "bnpl") add(`${root}/debts/${row.linkedDebtId}`, -repayment);
            if (debt.linkedAccountId) add(`${root}/accounts/${debt.linkedAccountId}`, repayment);
            if (row.linkedPlanId) add(`${root}/debts/${row.linkedDebtId}/bnpl_plans/${row.linkedPlanId}`, -repayment);
        }
    }
    if (row.sourceAccountId) {
        const outgoing = cents(chargeContribution(row));
        add(`${root}/accounts/${row.sourceAccountId}`, -outgoing);
        for (const [id, debt] of debts) if (debt.linkedAccountId === row.sourceAccountId) add(`${root}/debts/${id}`, outgoing);
    }
    if (row.sourceDebtId) add(`${root}/debts/${row.sourceDebtId}`, cents(chargeContribution(row)));
    return effects;
}

const nonZero = (effects: Effects): Effects =>
    Object.fromEntries(Object.entries(effects).filter(([, amount]) => amount !== 0).sort(([a], [b]) => a.localeCompare(b)));
const sameEffects = (a: Effects, b: Effects) => JSON.stringify(nonZero(a)) === JSON.stringify(nonZero(b));

/** Key-order-independent JSON, so the fingerprint only moves when data does. */
const canonical = (value: unknown): string => {
    if (value instanceof admin.firestore.Timestamp) return `ts:${value.toMillis()}:${value.nanoseconds}`;
    if (value instanceof admin.firestore.DocumentReference) return `ref:${value.path}`;
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Row)[k])}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "undefined";
};

/** Every document under users/{uid}, except receipts, as one hash. */
export async function fingerprintUser(db: admin.firestore.Firestore, uid: string): Promise<string> {
    const lines: string[] = [];
    async function walk(ref: admin.firestore.DocumentReference) {
        const snap = await ref.get();
        if (snap.exists) lines.push(`${ref.path} ${canonical(snap.data())} ${snap.updateTime!.toMillis()}`);
        for (const collection of await ref.listCollections()) {
            if (collection.id === PAYMENT_STATE) continue;
            for (const doc of await collection.listDocuments()) await walk(doc);
        }
    }
    await walk(db.doc(`users/${uid}`));
    return createHash("sha256").update(lines.sort().join("\n")).digest("hex");
}

/** Dry run: reads only. Returns the report and the receipts it would create. */
export async function planPaymentBaseline(db: admin.firestore.Firestore, uid: string): Promise<{ report: BaselineReport; entries: BaselineEntry[] }> {
    const root = `users/${uid}`;
    const [transactions, receipts, debtSnaps, accountSnaps] = await Promise.all([
        db.collection(`${root}/transactions`).get(),
        db.collection(`${root}/${PAYMENT_STATE}`).get(),
        db.collection(`${root}/debts`).get(),
        db.collection(`${root}/accounts`).get(),
    ]);
    const cutover = baselineCutover(db);
    const debts = new Map(debtSnaps.docs.map(d => [d.id, d.data()]));
    const targets = new Map<string, Snap>();
    for (const snap of [...debtSnaps.docs, ...accountSnaps.docs]) targets.set(snap.ref.path, snap);
    for (const debt of debtSnaps.docs) {
        for (const plan of (await debt.ref.collection("bnpl_plans").get()).docs) targets.set(plan.ref.path, plan);
    }
    const existing = new Map(receipts.docs.map(r => [r.id, r.data()]));

    const report: BaselineReport = {
        userId: uid, transactions: transactions.size, alreadyBaselined: 0, afterCutoverWithoutReceipt: 0,
        toCreate: 0, created: 0, applied: false,
        latestTransactionWrite: null, receiptMismatches: [], ruleDifferences: [], missingTargets: [],
        bnplPlanDrift: [], zeroFlooredDebts: [], changedSincePlan: [],
        fingerprintBefore: await fingerprintUser(db, uid), fingerprintAfter: null,
    };
    const entries: BaselineEntry[] = [];
    let latest = 0;
    const paidAgainst = new Map<string, number>();
    const planPaid = new Map<string, number>();

    for (const tx of transactions.docs) {
        latest = Math.max(latest, tx.updateTime.toMillis());
        const data = tx.data();
        const row = financialRow(data);
        const prior = existing.get(`tx_${tx.id}`);
        if (prior) {
            report.alreadyBaselined++;
            if (JSON.stringify(financialRow(prior.row)) !== JSON.stringify(row)) {
                report.receiptMismatches.push({ transactionId: tx.id, reason: "receipt row differs from the transaction (an event may still be pending)" });
            }
            continue;
        }
        if (atOrAfterCutover(tx.createTime, cutover)) {
            report.afterCutoverWithoutReceipt++;
            continue;
        }
        const legacy = legacyEffects(root, data, debts);
        let current: Effects | string;
        try { current = currentEffects(root, data, debts); } catch (error) { current = `today's trigger rejects this row: ${(error as Error).message}`; }
        if (typeof current === "string" || !sameEffects(legacy, current)) {
            report.ruleDifferences.push({ transactionId: tx.id, legacy: nonZero(legacy), current: typeof current === "string" ? current : nonZero(current) });
        }
        // As the trigger does: no effect is recorded against a missing target.
        const effects: Effects = {};
        const targetCreatedAt: Record<string, admin.firestore.Timestamp> = {};
        for (const [path, amount] of Object.entries(nonZero(legacy))) {
            const target = targets.get(path);
            if (!target) { report.missingTargets.push({ transactionId: tx.id, path }); continue; }
            effects[path] = amount;
            targetCreatedAt[path] = target.createTime!;
            if (amount < 0) paidAgainst.set(path, (paidAgainst.get(path) || 0) - amount);
            if (path.includes("/bnpl_plans/")) planPaid.set(path, (planPaid.get(path) || 0) - amount);
        }
        for (const field of ["linkedDebtId", "sourceDebtId"]) {
            if (data[field] && !debts.has(data[field])) report.missingTargets.push({ transactionId: tx.id, path: `${root}/debts/${data[field]}` });
        }
        entries.push({ transactionId: tx.id, updateTime: tx.updateTime, row, effects, targetCreatedAt });
    }
    report.toCreate = entries.length;
    report.latestTransactionWrite = latest ? new Date(latest).toISOString() : null;

    for (const [path, snap] of targets) {
        const data = snap.data()!;
        if (path.includes("/bnpl_plans/")) {
            const expected = Math.max(0, cents(data.totalAmount || 0) - (planPaid.get(path) || 0));
            if (expected !== cents(data.remainingBalance || 0)) {
                report.bnplPlanDrift.push({ path, status: data.status ?? null, remainingBalance: data.remainingBalance ?? 0, expected: expected / 100 });
            }
        } else if (path.includes("/debts/") && data.type !== "credit_card" && cents(data.balance || 0) === 0 && paidAgainst.get(path)) {
            report.zeroFlooredDebts.push({ path, paidAgainst: paidAgainst.get(path)! / 100 });
        }
    }
    return { report, entries };
}

/**
 * Apply a plan. Each receipt is created in its own transaction that re-reads
 * the row, the receipt and every target: a row edited since the plan, or a
 * target recreated since, is skipped and listed rather than written stale.
 */
export async function applyPaymentBaseline(db: admin.firestore.Firestore, uid: string, plan: { report: BaselineReport; entries: BaselineEntry[] }): Promise<BaselineReport> {
    const report = { ...plan.report, applied: true, created: 0, changedSincePlan: [] as string[] };
    for (const entry of plan.entries) {
        const source = db.doc(`users/${uid}/transactions/${entry.transactionId}`);
        const receipt = db.doc(`users/${uid}/${PAYMENT_STATE}/tx_${entry.transactionId}`);
        const outcome = await db.runTransaction(async t => {
            const paths = Object.keys(entry.targetCreatedAt);
            const [sourceSnap, receiptSnap, ...targetSnaps] = await t.getAll(source, receipt, ...paths.map(p => db.doc(p)));
            if (receiptSnap.exists) return "exists";
            if (!sourceSnap.createTime) return "changed";
            if (atOrAfterCutover(sourceSnap.createTime, baselineCutover(db))) return "after-cutover";
            if (!sourceSnap.updateTime?.isEqual(entry.updateTime)) return "changed";
            if (targetSnaps.some((snap, i) => !snap.exists || !snap.createTime!.isEqual(entry.targetCreatedAt[paths[i]]))) return "changed";
            t.create(receipt, {
                row: entry.row, effects: entry.effects, targetCreatedAt: entry.targetCreatedAt, version: 1,
                // As a restore does: event snapshots up to this version are
                // already reflected and must not be read as invoice companions.
                invoiceBaselineThrough: entry.updateTime,
                baseline: { source: "payment-baseline", legacyRules: "ed20de4", at: admin.firestore.FieldValue.serverTimestamp() },
            });
            return "created";
        });
        if (outcome === "created") report.created++;
        else if (outcome === "after-cutover") report.afterCutoverWithoutReceipt++;
        else if (outcome === "changed") report.changedSincePlan.push(entry.transactionId);
    }
    report.fingerprintAfter = await fingerprintUser(db, uid);
    return report;
}
