import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { FUNCTIONS_REGION } from "./genai";
import { financialRow } from "./triggers";

/** A payment saved longer ago than this is not "being counted": its event failed or was lost. */
const COUNTING_LIMIT_MS = 15 * 60 * 1000;

export type BalanceKind = "debts" | "accounts";

/**
 * BL-O448: how many payments can still change this balance.
 *
 * `onTransactionWrite` counts a payment some seconds after it was saved, and
 * writes in its receipt which version of the row it counted. A row that is not
 * the row in its receipt still waits. This only reads. The trigger stays the
 * only writer of payment money.
 *
 * `saved`: payments that were saved or changed. `deleted`: payments that are
 * gone, but still counted. Nothing says when a row was deleted, so a lost
 * delete event would stay here for ever. The caller must not wait for ever.
 */
export async function findWaitingPayments(db: admin.firestore.Firestore, uid: string, kind: BalanceKind, id: string, now = Date.now()) {
    const root = db.collection("users").doc(uid);
    const [rows, receipts, debts] = await Promise.all([
        root.collection("transactions").get(), root.collection("_paymentState").get(), root.collection("debts").get(),
    ]);
    // A debt and its linked account move together.
    const linkOf = (debt: admin.firestore.QueryDocumentSnapshot): string | undefined => debt.data().linkedAccountId;
    const account = kind === "accounts" ? id : debts.docs.filter(debt => debt.id === id).map(linkOf)[0];
    const debtIds = new Set(account ? debts.docs.filter(debt => linkOf(debt) === account).map(debt => debt.id) : []);
    if (kind === "debts") debtIds.add(id);
    const path = `${root.path}/${kind}/${id}`;
    const moves = (row: admin.firestore.DocumentData | null | undefined) => !!row
        && (debtIds.has(row.linkedDebtId) || debtIds.has(row.sourceDebtId) || (!!account && row.sourceAccountId === account));

    const counted = new Map(receipts.docs.filter(receipt => receipt.id.startsWith("tx_")).map(receipt => [receipt.id.slice(3), receipt.data()]));
    let saved = 0;
    let neverCounted = 0;
    for (const row of rows.docs) {
        const receipt = counted.get(row.id);
        counted.delete(row.id);
        if (!moves(row.data()) && !moves(receipt?.row) && receipt?.effects?.[path] === undefined) continue;
        const same = !!receipt && JSON.stringify(financialRow(receipt.row ?? undefined)) === JSON.stringify(financialRow(row.data()));
        if (same) continue;
        if (now - row.updateTime.toMillis() < COUNTING_LIMIT_MS) saved++; else neverCounted++;
    }
    if (neverCounted) console.warn(`[waitingPayments] ${neverCounted} payments are older than 15 minutes and not counted`);
    const deleted = [...counted.values()].filter(receipt => receipt.row && (moves(receipt.row) || receipt.effects?.[path] !== undefined)).length;
    return { saved, deleted };
}

export const waitingPayments = onCall({ region: FUNCTIONS_REGION, cors: true }, async request => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in required.");
    const { kind, id } = request.data ?? {};
    if ((kind !== "debts" && kind !== "accounts") || typeof id !== "string" || !id || id.includes("/")) {
        throw new HttpsError("invalid-argument", "A debt or an account is required.");
    }
    return findWaitingPayments(admin.firestore(), uid, kind, id);
});
