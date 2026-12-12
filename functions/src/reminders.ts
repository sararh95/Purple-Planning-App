import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import * as admin from "firebase-admin";
import * as webpush from "web-push";
import { FUNCTIONS_REGION } from "./genai";
import { pacificDateString } from "./bnplAggregation";

/**
 * Bill reminders — Phase 4 (push delivery).
 *
 * Standard Web Push with our own VAPID keys (no FCM console setup, no new
 * vendors). The client subscribes in Settings and stores the subscription
 * under users/{uid}/pushSubs/{id}; every morning sendBillReminders checks the
 * next few days of subscription renewals and debt due dates and pushes one
 * summary notification per device. Dead subscriptions (404/410) are pruned.
 */

export const VAPID_PUBLIC_KEY =
    "BAAVMwdTbwuKEiHznWJBNXzoupLdbSS4TzTenxKNsnsCUuOI8p6KyTq-dScJX2MzXaJGyaBQzm1gppLvsx4J77A";
const vapidPrivateKey = defineSecret("VAPID_PRIVATE_KEY");

const HORIZON_DAYS = 3;

export interface UpcomingBill {
    name: string;
    amount: number;
    daysUntil: number; // 0 = today
    dateStr: string;   // YYYY-MM-DD
}

const dayMs = 86400000;
const toLocalMidnight = (d: Date) => {
    const [year, month, day] = pacificDateString(d).split("-").map(Number);
    return new Date(year, month - 1, day);
};
const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const clampDay = (y: number, m: number, day: number) =>
    new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()));

/** Pure — exercised directly by the emulator test suite (scenario 9). */
export function computeUpcomingBills(
    subscriptions: any[],
    debts: any[],
    now: Date,
    horizonDays: number = HORIZON_DAYS
): UpcomingBill[] {
    const today = toLocalMidnight(now);
    const bills: UpcomingBill[] = [];

    for (const sub of subscriptions) {
        if (!sub?.renewalDate || typeof sub.renewalDate !== "string") continue;
        const [ay, am, ad] = sub.renewalDate.split("-").map(Number);
        if (!ay || !am || !ad) continue;
        const anchor = new Date(ay, am - 1, ad);
        const freq = String(sub.frequency || "Monthly").toLowerCase();

        let next: Date;
        if (freq === "weekly") {
            const diff = Math.ceil((today.getTime() - anchor.getTime()) / dayMs);
            const offset = diff <= 0 ? -diff : (7 - (diff % 7)) % 7;
            next = new Date(today.getTime() + offset * dayMs);
        } else if (freq === "yearly") {
            next = clampDay(today.getFullYear(), am - 1, ad);
            if (next < today) next = clampDay(today.getFullYear() + 1, am - 1, ad);
        } else { // monthly
            next = clampDay(today.getFullYear(), today.getMonth(), ad);
            if (next < today) next = clampDay(today.getFullYear(), today.getMonth() + 1, ad);
        }

        const daysUntil = Math.round((next.getTime() - today.getTime()) / dayMs);
        if (daysUntil >= 0 && daysUntil <= horizonDays) {
            bills.push({ name: sub.name || "Subscription", amount: sub.cost || 0, daysUntil, dateStr: fmt(next) });
        }
    }

    for (const debt of debts) {
        const day = Number(debt?.dueDate);
        if (!day || day < 1 || day > 31) continue;
        if (!(debt.minPayment > 0) || !(debt.balance > 0)) continue;

        let next = clampDay(today.getFullYear(), today.getMonth(), day);
        if (next < today) next = clampDay(today.getFullYear(), today.getMonth() + 1, day);

        const daysUntil = Math.round((next.getTime() - today.getTime()) / dayMs);
        if (daysUntil >= 0 && daysUntil <= horizonDays) {
            bills.push({ name: `${debt.name || "Debt"} payment`, amount: debt.minPayment, daysUntil, dateStr: fmt(next) });
        }
    }

    return bills.sort((a, b) => a.daysUntil - b.daysUntil);
}

function billsToMessage(bills: UpcomingBill[]): { title: string; body: string } {
    const title = bills.length === 1
        ? "1 bill coming up"
        : `${bills.length} bills coming up`;
    const label = (b: UpcomingBill) =>
        `${b.name} ($${Math.round(b.amount * 100) / 100}) ${b.daysUntil === 0 ? "TODAY" : b.daysUntil === 1 ? "tomorrow" : `in ${b.daysUntil} days`}`;
    const shown = bills.slice(0, 4).map(label);
    if (bills.length > 4) shown.push(`…and ${bills.length - 4} more`);
    return { title, body: shown.join("\n") };
}

async function pushToUser(
    db: admin.firestore.Firestore,
    uid: string,
    payload: { title: string; body: string; url?: string }
): Promise<number> {
    const subsSnap = await db.collection(`users/${uid}/pushSubs`).get();
    if (subsSnap.empty) return 0;

    webpush.setVapidDetails("https://purple-planning.web.app", VAPID_PUBLIC_KEY, vapidPrivateKey.value());
    let delivered = 0;

    for (const doc of subsSnap.docs) {
        const sub = doc.data()?.subscription;
        if (!sub?.endpoint) continue;
        try {
            await webpush.sendNotification(sub, JSON.stringify(payload));
            delivered++;
        } catch (err: any) {
            if (err?.statusCode === 404 || err?.statusCode === 410) {
                await doc.ref.delete(); // subscription expired — prune
            } else {
                console.warn(`[push] send failed for ${uid}/${doc.id}:`, err?.statusCode ?? err);
            }
        }
    }
    return delivered;
}

/** Daily 08:00 PT: one summary notification per user with upcoming bills. */
export const sendBillReminders = onSchedule(
    { schedule: "0 8 * * *", timeZone: "America/Los_Angeles", timeoutSeconds: 540, secrets: [vapidPrivateKey] },
    async () => {
        const db = admin.firestore();
        const users = await db.collection("users").listDocuments();
        let notified = 0;

        for (const userRef of users) {
            const subsSnap = await db.collection(`users/${userRef.id}/pushSubs`).limit(1).get();
            if (subsSnap.empty) continue; // opted out / never opted in

            const [subscriptions, debts] = await Promise.all([
                db.collection(`users/${userRef.id}/subscriptions`).get(),
                db.collection(`users/${userRef.id}/debts`).get()
            ]);
            const bills = computeUpcomingBills(
                subscriptions.docs.map(d => d.data()),
                debts.docs.map(d => d.data()),
                new Date()
            );
            if (bills.length === 0) continue;

            const msg = billsToMessage(bills);
            notified += await pushToUser(db, userRef.id, { ...msg, url: "/#/dashboard" });
        }
        console.log(`[sendBillReminders] delivered to ${notified} device(s)`);
    }
);

/** Settings "Send test reminder" button — instant end-to-end verification. */
export const sendTestReminder = onCall(
    { region: FUNCTIONS_REGION, secrets: [vapidPrivateKey] },
    async (request) => {
        if (!request.auth) throw new HttpsError("unauthenticated", "You must be signed in.");
        const delivered = await pushToUser(admin.firestore(), request.auth.uid, {
            title: "Purple Planning 💜",
            body: "Test reminder — bill notifications are working!",
            url: "/#/dashboard"
        });
        if (delivered === 0) {
            throw new HttpsError("failed-precondition", "No active reminder subscription found for this account.");
        }
        return { delivered };
    }
);
