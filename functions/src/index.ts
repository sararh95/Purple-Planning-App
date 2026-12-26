import * as admin from "firebase-admin";

// initializeApp must run before anything touches admin.firestore()/storage().
// The re-exports below compile to require() calls in source order, so the
// imported modules load AFTER this line — keep it first.
admin.initializeApp();

// ── AI callables (v2, secret-backed — see ai.ts / genai.ts) ─────────────────
export {
    generateFinancialInsightsCall,
    chatWithFinancialAI,
    categorizeTransactions,
    parseBankStatement
} from "./ai";

// ── Account lifecycle ────────────────────────────────────────────────────────
export { deleteMyAccount, clearMyData } from "./account";
export { beforeUserCreated } from "./signupGate";

// ── Snapshots (server-side restore, BL-O2) ───────────────────────────────────
export { restoreSnapshotCall } from "./snapshots";

// ── Budget reconciliation (BL-O3: backend is the sole writer of spent) ───────
export { reconcileBudgetsDaily, reconcileMyBudgets } from "./budgets";

// ── Loan-allocation repair (BL-O107) ─────────────────────────────────────────
// One-time correction for loans written down by their own disbursement income,
// back when the debt cascade ignored transaction type. Dry-run by default.
export { reconcileLoanAllocations } from "./loanRepair";
export { reconcileAccountMirrors } from "./accountMirrorRepair";

// ── Bill reminders — DORMANT by Sara's request (2026-07-12) ──────────────────
// Built and verified, then deactivated: functions deleted from prod, exports
// commented so a plain `deploy --only functions` cannot resurrect them.
// To re-enable: uncomment here + <RemindersCard /> in Settings.tsx, deploy.
// export { sendBillReminders, sendTestReminder } from "./reminders";

// ── Cascade triggers ─────────────────────────────────────────────────────────
export { onTransactionWrite } from "./triggers";
export { waitingPayments } from "./waitingPayments"; // Read-only: a typed balance waits for it (BL-O448).
export { onBNPLPlanWrite, refreshBnplMinimumsDaily } from "./triggers/bnplTriggers";

// ── Deliberately DELETED (do not re-add) ─────────────────────────────────────
// • generateFinancialInsights — onRequest stub that only returned a 400.
// • configureStorageCORS — UNAUTHENTICATED public endpoint that let anyone
//   rewrite the Storage bucket's CORS policy. If CORS setup is ever needed,
//   run it once locally:  gsutil cors set cors.json gs://<bucket>
// • triggers/transactionTriggers.ts — dead duplicate of onTransactionWrite
//   with a top-level admin.firestore() crash hazard.
// • verify_bnpl_script.ts — dev utility, moved to functions/scripts/.
