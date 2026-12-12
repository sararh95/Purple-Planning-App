// Integration suite for the money-math triggers, run against the emulators.
// `npm run test:functions` from the repo root boots emulators, runs this, and
// shuts down. Guards BL-017 and the cascade logic generally.
//
// Scenarios:
//   1. CREATE  linked expense  -> debt balance down, budget spent up
//   2. UPDATE  amount 100->150 -> both adjust by the delta
//   3. DELETE  the transaction -> both fully reverted
//   4. BNPL    plan write      -> onBNPLPlanWrite aggregates parent debt
//   5. RESTORE _isRestore flag -> cascade SKIPPED, flag cleaned (BL snapshot guard)
//   8. ACCOUNT sourceAccountId  -> account debited on create, restored on delete (BL-O36/O45)
//   9. BNPL    installment paid -> plan decremented exactly ONCE (BL-O38/O71)
//  10. BUDGET  trigger and reconcile agree on one rule (BL-O39/O42/O59)
//  11. BNPL    nightly minimum refresh carries arrears forward (BL-O41/O112)
//  12. LOAN    disbursement income is not a repayment, + the repair (BL-O107)
//  13. BNPL    old-style (embedded) plans are never erased, both paths (BL-O141)
// Fail closed: demo IDs alone do not prevent a non-emulated Storage call.
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST']) {
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env[key] || '')) {
        throw new Error(`Cascade tests require a loopback ${key}`);
    }
}
if (!process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('Cascade tests require a demo project');
const functionsHost = process.env.FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(functionsHost)) throw new Error('Functions must be emulated locally');

const admin = require("firebase-admin");
const { clearFixtureUser } = require('./emulator-fixtures.cjs');
// GCLOUD_PROJECT is set by `firebase emulators:exec` — lets CI run against a
// demo- project id. The guards above also require every service this suite uses.
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = admin.firestore();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

// BL-O188: the server picks its month on the Pacific calendar, so these dates must too.
// CI runs this suite on UTC, and a developer machine may run on any zone.
const { pacificDateString } = require("../lib/bnplAggregation.js");
const pacificMonth = (d) => pacificDateString(d).slice(0, 7);
const monthBefore = (monthKey) => {
    const [y, m] = monthKey.split("-").map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

function report(name, ok, detail = "") {
    results.push(ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

/** Poll until check() is truthy or the deadline passes. */
async function waitFor(check, ms = 40000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (await check()) return true;
        await sleep(1000);
    }
    return false;
}

(async () => {
    const uid = "qa-trigger-test";
    const userRef = db.collection("users").doc(uid);
    const debtRef = userRef.collection("debts").doc("test-debt");
    const budgetRef = userRef.collection("budgets").doc("TestCat_2026-07");
    const txRef = userRef.collection("transactions").doc("test-tx");

    // ── Scenario 1: CREATE cascade ───────────────────────────────────────────
    await debtRef.set({ id: "test-debt", name: "Test Card", balance: 500, type: "credit_card", rate: 20, minPayment: 25 });
    await budgetRef.set({ id: "TestCat_2026-07", category: "TestCat", limit: 200, spent: 0, month: "2026-07" });
    await txRef.set({ id: "test-tx", amount: 100, type: "expense", category: "TestCat", date: "2026-07-07", description: "trigger test", linkedDebtId: "test-debt" });

    const createOK = await waitFor(async () => {
        const [d, b] = await Promise.all([debtRef.get(), budgetRef.get()]);
        return d.data()?.balance === 400 && b.data()?.spent === 100;
    });
    report("CREATE cascade: debt 500->400, budget spent 0->100", createOK);

    // ── Scenario 2: UPDATE amount cascade ────────────────────────────────────
    await txRef.update({ amount: 150 });
    const updateOK = await waitFor(async () => {
        const [d, b] = await Promise.all([debtRef.get(), budgetRef.get()]);
        return d.data()?.balance === 350 && b.data()?.spent === 150;
    });
    report("UPDATE cascade: amount 100->150 -> debt 350, spent 150", updateOK);

    // ── Scenario 3: DELETE cascade (full revert) ─────────────────────────────
    await txRef.delete();
    const deleteOK = await waitFor(async () => {
        const [d, b] = await Promise.all([debtRef.get(), budgetRef.get()]);
        return d.data()?.balance === 500 && b.data()?.spent === 0;
    });
    report("DELETE cascade: full revert to debt 500, spent 0", deleteOK);

    // ── Scenario 4: BNPL plan aggregation trigger ────────────────────────────
    const bnplRef = userRef.collection("debts").doc("test-bnpl");
    const now = new Date();
    const thisMonthDue = `${pacificMonth(now)}-15`;
    await bnplRef.set({ id: "test-bnpl", name: "Test BNPL", balance: 0, type: "bnpl", rate: 0, minPayment: 0 });
    await bnplRef.collection("bnpl_plans").doc("plan-1").set({
        id: "plan-1", userId: uid, status: "active", merchant: "Test Shop",
        remainingBalance: 300,
        installments: [
            { id: "i1", amount: 75, dueDate: thisMonthDue, status: "pending" },
            { id: "i2", amount: 75, dueDate: "2099-01-15", status: "pending" }
        ]
    });
    const bnplOK = await waitFor(async () => {
        const d = await bnplRef.get();
        // Parent debt aggregates: balance = plan remaining, minPayment = pending due this month
        return d.data()?.balance === 300 && d.data()?.minPayment === 75;
    });
    report("BNPL trigger: parent debt balance=300, minPayment=75 (this month)", bnplOK);

    // ── Scenario 5: snapshot-restore guard ───────────────────────────────────
    const restoreTxRef = userRef.collection("transactions").doc("restore-tx");
    await restoreTxRef.set({
        id: "restore-tx", amount: 100, type: "expense", category: "TestCat",
        date: "2026-07-07", description: "restore test",
        linkedDebtId: "test-debt", _isRestore: true
    });
    // The trigger must clean the flag WITHOUT cascading (debt stays 500, spent stays 0)
    const flagCleaned = await waitFor(async () => {
        const t = await restoreTxRef.get();
        return t.exists && t.data()?._isRestore === undefined;
    });
    await sleep(3000); // give any (incorrect) cascade time to appear
    const [dAfter, bAfter] = await Promise.all([debtRef.get(), budgetRef.get()]);
    const noCascade = dAfter.data()?.balance === 500 && bAfter.data()?.spent === 0;
    report("RESTORE guard: _isRestore flag cleaned", flagCleaned);
    report("RESTORE guard: cascade skipped (debt 500, spent 0 unchanged)", noCascade,
        `debt=${dAfter.data()?.balance} spent=${bAfter.data()?.spent}`);

    // ── Scenario 6: snapshot restore is SWITCHED OFF (BL-O48) ───────────────
    //
    // This scenario used to assert the BL-O2 restore semantics: ghosts deleted,
    // docs restored, cascade suppressed via _isRestore. Restore was switched off
    // on 2026-08-19 (BL-O48) because snapshots never captured BNPL plans, so a
    // restore left the account in a state that never existed.
    //
    // The setup below is kept verbatim on purpose. When BL-O99 is fixed and
    // restore is re-enabled, restore the original assertions from git history —
    // the fixture they need is already here.
    const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "localhost:9099";
    const projectId = process.env.GCLOUD_PROJECT || "purple-planning";
    const signup = await fetch(
        `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-emulator-key`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ returnSecureToken: true }) }
    ).then(r => r.json());
    const rUid = signup.localId;

    // Current state: drifted debt (123) + a ghost transaction not in the snapshot
    await db.doc(`users/${rUid}/debts/d1`).set({ id: "d1", name: "Card", balance: 123, type: "credit_card", rate: 10, minPayment: 10 });
    await db.doc(`users/${rUid}/transactions/ghost`).set({ id: "ghost", amount: 5, type: "expense", category: "NoBudget", date: "2026-07-01", description: "ghost tx" });
    await db.doc(`users/${rUid}/snapshots/s1`).set({
        id: "s1", name: "test snap", createdAt: new Date().toISOString(),
        data: {
            transactions: [{ id: "t1", amount: 100, type: "expense", category: "NoBudget", date: "2026-07-02", description: "snap tx", linkedDebtId: "d1" }],
            budgets: [], goals: [], accounts: [], subscriptions: [],
            debts: [{ id: "d1", name: "Card", balance: 500, type: "credit_card", rate: 10, minPayment: 10 }],
            incomeSources: [], sinkingFunds: [], loanAllocations: [],
            budgetStrategy: "zero_based", budgetActive: true, debtStrategy: "snowball"
        }
    });

    const restoreResp = await fetch(
        `http://${functionsHost}/${projectId}/us-west3/restoreSnapshotCall`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${signup.idToken}` },
            body: JSON.stringify({ data: { snapshotId: "s1" } })
        }
    ).then(r => r.json()).catch(e => ({ error: String(e) }));

    // The refusal itself.
    const refused = restoreResp?.error?.status === "FAILED_PRECONDITION";

    // And — the assertion that actually matters — that it refused BEFORE
    // touching anything. Checking only the error message would still pass if the
    // callable had half-restored and then thrown.
    const [g, t, d] = await Promise.all([
        db.doc(`users/${rUid}/transactions/ghost`).get(),
        db.doc(`users/${rUid}/transactions/t1`).get(),
        db.doc(`users/${rUid}/debts/d1`).get()
    ]);
    const untouched = g.exists            // ghost NOT cleaned up
        && !t.exists                      // snapshot doc NOT written
        && d.data()?.balance === 123;     // drifted balance NOT rolled back

    report("RESTORE callable is switched off (BL-O48) and writes nothing", refused && untouched,
        JSON.stringify({ refused, untouched, resp: restoreResp?.error?.status }).slice(0, 150));
    await clearFixtureUser(db, rUid);

    // ── Scenario 7: budget reconciliation (BL-O3) ────────────────────────────
    const { reconcileBudgetsForUser } = require("../lib/budgets.js");
    const cUid = "qa-reconcile-test";
    const now2 = new Date();
    const mk = pacificMonth(now2);
    const lmStr = `${monthBefore(mk)}-15`;

    // Global budget with badly drifted spent + a correct monthly budget
    await db.doc(`users/${cUid}/budgets/Food`).set({ id: "Food", category: "Food", limit: 300, spent: 9999 });
    await db.doc(`users/${cUid}/budgets/Fun_${mk}`).set({ id: `Fun_${mk}`, category: "Fun", limit: 100, spent: 0, month: mk });
    // This month: Food 40 expense, Food 10 refund, Fun 25 expense. Last month: Food 500 (must NOT count)
    await db.doc(`users/${cUid}/transactions/c1`).set({ id: "c1", amount: 40, type: "expense", category: "Food", date: `${mk}-05`, description: "groceries" });
    await db.doc(`users/${cUid}/transactions/c2`).set({ id: "c2", amount: 10, type: "income", category: "Food", date: `${mk}-06`, description: "refund" });
    await db.doc(`users/${cUid}/transactions/c3`).set({ id: "c3", amount: 25, type: "expense", category: "Fun", date: `${mk}-07`, description: "cinema" });
    await db.doc(`users/${cUid}/transactions/c4`).set({ id: "c4", amount: 500, type: "expense", category: "Food", date: lmStr, description: "old groceries" });
    await sleep(6000); // let the incremental trigger finish its own writes first

    await reconcileBudgetsForUser(db, cUid, now2);
    const [foodDoc, funDoc] = await Promise.all([
        db.doc(`users/${cUid}/budgets/Food`).get(),
        db.doc(`users/${cUid}/budgets/Fun_${mk}`).get()
    ]);
    const reconcileOK = foodDoc.data()?.spent === 30 && funDoc.data()?.spent === 25;
    report("RECONCILE (BL-O3): global budget month-scoped to 30, monthly to 25", reconcileOK,
        `food=${foodDoc.data()?.spent} fun=${funDoc.data()?.spent}`);
    await clearFixtureUser(db, cUid);

    // ── Scenario 10: trigger and reconcile AGREE (BL-O39 / BL-O42) ──────────
    // The heart of it: the trigger used an exact, CASE-SENSITIVE category query
    // while the reconcile matched category OR description, lowercased. So the
    // reconcile did not heal drift — it manufactured it at 03:10 every night by
    // overwriting the trigger's figure with a differently-computed one.
    //
    // This checks both halves in sequence: the trigger's incremental figure
    // first, then that a reconcile pass LEAVES IT ALONE.
    const aUid = "qa-agree-test";
    const amk = pacificMonth(now2);

    await db.doc(`users/${aUid}/budgets/Groceries_${amk}`).set({
        id: `Groceries_${amk}`, category: "Groceries", limit: 300, spent: 0, month: amk
    });
    // Case MISMATCH between transaction and budget, plus a refund. The old
    // trigger counted neither: its query was case-sensitive, and its callers
    // gated on type === 'expense' so income never reached a budget at all.
    await db.doc(`users/${aUid}/transactions/a1`).set({
        id: "a1", amount: 80, type: "expense", category: "groceries",
        date: `${amk}-05`, description: "weekly shop"
    });
    await db.doc(`users/${aUid}/transactions/a2`).set({
        id: "a2", amount: 30, type: "income", category: "GROCERIES",
        date: `${amk}-06`, description: "returned items"
    });

    const agreeRef = db.doc(`users/${aUid}/budgets/Groceries_${amk}`);
    const triggerOK = await waitFor(async () => (await agreeRef.get()).data()?.spent === 50);
    const afterTrigger = (await agreeRef.get()).data()?.spent;
    report("BUDGET RULE: case-insensitive match, income subtracts (80 - 30 = 50)", triggerOK,
        `spent=${afterTrigger}`);

    // Now the reconcile must agree rather than overwrite.
    await reconcileBudgetsForUser(db, aUid, now2);
    const afterReconcile = (await agreeRef.get()).data()?.spent;
    // Compare the two writers to EACH OTHER, not to a constant. Asserting a
    // fixed number here passed against the broken code by coincidence — the old
    // trigger left 0 and the old reconcile computed 50, which happened to be the
    // expected value. Equality is the property that actually matters.
    report("BUDGET RULE: reconcile AGREES with the trigger, does not manufacture drift",
        afterReconcile === afterTrigger,
        `trigger=${afterTrigger} reconcile=${afterReconcile}`);

    // A refund larger than the spending is legitimately negative (BL-O59).
    await db.doc(`users/${aUid}/transactions/a3`).set({
        id: "a3", amount: 200, type: "income", category: "Groceries",
        date: `${amk}-07`, description: "big refund"
    });
    const negOK = await waitFor(async () => (await agreeRef.get()).data()?.spent === -150);
    report("BUDGET RULE: spent may go negative when a refund exceeds spending", negOK,
        `spent=${(await agreeRef.get()).data()?.spent}`);

    // The stale-value gap this step CREATED, and the callable that closes it.
    // Budget.tsx now READS budget.spent instead of recomputing it, so a value
    // written under the old rules stays wrong on screen. Before reconcileMyBudgets
    // existed the only correction was the 03:10 schedule.
    await agreeRef.update({ spent: 9999 });          // as an old-rules value would be
    await reconcileBudgetsForUser(db, aUid, now2);   // what the callable invokes
    const healed = (await agreeRef.get()).data()?.spent;
    report("BUDGET RULE: an on-demand reconcile heals a stale stored value", healed === -150,
        `spent=${healed} (expected -150)`);

    await clearFixtureUser(db, aUid);

    // ── Scenario 8: bill-reminder computation (pure logic) ───────────────────
    const { computeUpcomingBills } = require("../lib/reminders.js");
    const rNow = new Date("2026-07-10T19:00:00Z"); // Fri 2026-07-10, noon Pacific
    const rBills = computeUpcomingBills(
        [
            { name: "Netflix", cost: 15, renewalDate: "2026-01-12", frequency: "Monthly" }, // day 12 → in 2 days
            { name: "Gym", cost: 30, renewalDate: "2026-07-20", frequency: "Monthly" },     // in 10 days → out of horizon
            { name: "Cloud", cost: 5, renewalDate: "2026-07-04", frequency: "Weekly" }      // Saturdays → Jul 11, in 1 day
        ],
        [
            { name: "Visa", minPayment: 50, balance: 400, dueDate: 10 },    // due TODAY
            { name: "PaidOff", minPayment: 50, balance: 0, dueDate: 11 },   // excluded: zero balance
            { name: "Loan", minPayment: 200, balance: 9000, dueDate: 25 }   // excluded: 15 days out
        ],
        rNow
    );
    const rGot = rBills.map(b => `${b.name}:${b.daysUntil}`).join(",");
    report("REMINDERS: horizon selection & ordering", rGot === "Visa payment:0,Cloud:1,Netflix:2", rGot);

    // ── Scenario 8: sourceAccountId cascade (BL-O36 / BL-O45) ───────────────
    // The suite had ZERO coverage of sourceAccountId, which is exactly why the
    // account cascade shipped broken. handleSourceAccountUpdate read, wrote, then
    // read again inside one transaction — illegal in Firestore, so every call
    // aborted and "paid from" balances never moved from any of six call sites.
    const acctRef = userRef.collection("accounts").doc("test-acct");
    const acctTxRef = userRef.collection("transactions").doc("test-acct-tx");

    await acctRef.set({ id: "test-acct", name: "Checking", type: "checking", balance: 1000 });
    await acctTxRef.set({
        id: "test-acct-tx", amount: 250, type: "expense", category: "NoBudget",
        date: "2026-07-08", description: "paid from checking", sourceAccountId: "test-acct"
    });

    const acctDebitOK = await waitFor(async () => (await acctRef.get()).data()?.balance === 750);
    report("SOURCE ACCOUNT create: balance 1000->750", acctDebitOK,
        `balance=${(await acctRef.get()).data()?.balance}`);

    // Deleting the expense must put the money back.
    await acctTxRef.delete();
    const acctRevertOK = await waitFor(async () => (await acctRef.get()).data()?.balance === 1000);
    report("SOURCE ACCOUNT delete: balance restored to 1000", acctRevertOK,
        `balance=${(await acctRef.get()).data()?.balance}`);

    // ── Scenario 9: BNPL installment paid ONCE (BL-O38 / BL-O71) ────────────
    // Two bugs cancelled each other here. The client decremented the plan AND
    // sent linkedPlanId so the trigger decremented it again — invisible only
    // because that trigger aborted on its own read-after-write. Fixing the
    // transaction without moving ownership would have subtracted twice. The
    // trigger is now the sole owner, so one payment must remove exactly one
    // installment.
    const payRef = userRef.collection("debts").doc("pay-bnpl");
    const payPlanRef = payRef.collection("bnpl_plans").doc("pay-plan");
    const payTxRef = userRef.collection("transactions").doc("pay-tx");

    // The linked account is ESSENTIAL to this scenario, not decoration. BL-O38
    // only aborts when a write happens before the plan read, and the account
    // write is what supplies it. Without linkedAccountId the trigger performs no
    // write for a BNPL debt, the read stays legal, and this test passes against
    // the broken code — verified, which is why it is here.
    const payAcctRef = userRef.collection("accounts").doc("pay-acct");
    await payAcctRef.set({ id: "pay-acct", name: "BNPL Funding", type: "checking", balance: 500 });
    await payRef.set({
        id: "pay-bnpl", name: "Pay BNPL", balance: 0, type: "bnpl", rate: 0, minPayment: 0,
        linkedAccountId: "pay-acct"
    });
    await payPlanRef.set({
        id: "pay-plan", userId: uid, status: "active", merchant: "Shop",
        remainingBalance: 200, installmentsPaid: 0,
        installments: [
            { id: "p1", amount: 100, dueDate: "2099-01-15", status: "pending" },
            { id: "p2", amount: 100, dueDate: "2099-02-15", status: "pending" }
        ]
    });
    await waitFor(async () => (await payRef.get()).data()?.balance === 200);

    // One installment paid: the client marks it, the expense drives the numbers.
    await payTxRef.set({
        id: "pay-tx", amount: 100, type: "expense", category: "Debt",
        date: "2026-07-09", description: "BNPL Payment: Shop",
        linkedDebtId: "pay-bnpl", linkedPlanId: "pay-plan", linkedInstallmentId: "p1"
    });

    const paidOnceOK = await waitFor(async () => {
        const d = (await payPlanRef.get()).data();
        return d?.remainingBalance === 100 && d?.installmentsPaid === 1;
    });
    const payPlanAfter = (await payPlanRef.get()).data();
    report("BNPL installment: remainingBalance 200->100 (ONCE, not 0)", paidOnceOK,
        `remaining=${payPlanAfter?.remainingBalance} installmentsPaid=${payPlanAfter?.installmentsPaid}`);

    // The double-decrement bug would land on exactly 0. Pin that specifically so
    // a regression reads as "subtracted twice" rather than a vague mismatch.
    report("BNPL installment: NOT double-decremented to 0",
        payPlanAfter?.remainingBalance !== 0,
        `remaining=${payPlanAfter?.remainingBalance}`);

    // ── BL-O113: re-dating the payment moves the installment's paidDate ──────
    //
    // handleBNPLDateUpdate used to read `debt.bnplPlans` — the LEGACY embedded
    // array — and this plan lives in the subcollection, where every plan written
    // since the migration lives. So the findIndex missed, the trigger returned
    // having done nothing, and the installment kept a paidDate that disagreed
    // with the transaction that set it, permanently. The old code cannot pass
    // this: there is no legacy array on `pay-bnpl` for it to find.
    await payTxRef.update({ date: "2026-07-11" });
    const paidDateOK = await waitFor(async () => {
        const d = (await payPlanRef.get()).data();
        return d?.installments?.find(i => i.id === "p1")?.paidDate === "2026-07-11";
    });
    const reDated = (await payPlanRef.get()).data()?.installments?.find(i => i.id === "p1");
    report("BNPL date edit: installment paidDate follows the transaction (V2 plan)",
        paidDateOK, `paidDate=${reDated?.paidDate}`);

    // ── Cleanup ─────────────────────────────────────────────────────────────
    await clearFixtureUser(db, uid);

    // ── Scenario 10: clearMyData wipes the WHOLE tree, keeps the sign-in (BL-O68) ─
    //
    // The old client-side wipe looped a hardcoded list of eight collections. The
    // five it forgot are all seeded below, plus a BNPL plan in a subcollection —
    // the one a client `deleteDoc` on the parent can never reach. The assertion
    // that matters is that ALL of them are gone AND the auth user survives:
    // routing this button at deleteMyAccount would have "passed" a
    // data-is-gone check while locking the user out.
    const wipeSignup = await fetch(
        `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-emulator-key`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ returnSecureToken: true }) }
    ).then(r => r.json());
    const wipeUid = wipeSignup.localId;

    await Promise.all([
        // the eight the old code knew about (one representative each)
        db.doc(`users/${wipeUid}/transactions/x`).set({ id: "x", amount: 1, type: "expense", category: "C", date: "2026-07-01", description: "d" }),
        db.doc(`users/${wipeUid}/debts/x`).set({ id: "x", name: "Card", balance: 10, type: "bnpl", rate: 0, minPayment: 1 }),
        db.doc(`users/${wipeUid}/budgets/x`).set({ id: "x", category: "C", limit: 1, spent: 0 }),
        db.doc(`users/${wipeUid}/goals/x`).set({ id: "x", name: "G" }),
        db.doc(`users/${wipeUid}/accounts/x`).set({ id: "x", name: "A", type: "checking", balance: 1 }),
        db.doc(`users/${wipeUid}/subscriptions/x`).set({ id: "x", name: "S" }),
        db.doc(`users/${wipeUid}/incomeSources/x`).set({ id: "x", name: "I" }),
        db.doc(`users/${wipeUid}/sinkingFunds/x`).set({ id: "x", name: "F" }),
        // the five it MISSED
        db.doc(`users/${wipeUid}/loanAllocations/x`).set({ id: "x" }),
        db.doc(`users/${wipeUid}/monthlyClosures/2026-07`).set({ id: "2026-07", isClosed: true }),
        db.doc(`users/${wipeUid}/snapshots/x`).set({ id: "x", name: "snap" }),
        db.doc(`users/${wipeUid}/usage/x`).set({ count: 1 }),
        db.doc(`users/${wipeUid}/pushSubs/x`).set({ endpoint: "e" }),
        db.doc(`users/${wipeUid}/settings/preferences`).set({ onboardingCompleted: true }),
        // and the subcollection a client deleteDoc can never reach
        db.doc(`users/${wipeUid}/debts/x/bnpl_plans/p1`).set({ id: "p1", userId: wipeUid, merchant: "M", totalAmount: 10, remainingBalance: 10, status: "active", installments: [] })
    ]);
    await sleep(1500);

    // Prove the fixture actually landed. Without this the "everything is gone"
    // assertion below passes trivially when a seed write silently failed — which
    // is exactly how an earlier BNPL scenario in this suite passed against
    // broken code.
    const seededPaths = [
        "transactions/x", "debts/x", "budgets/x", "goals/x", "accounts/x",
        "subscriptions/x", "incomeSources/x", "sinkingFunds/x",
        "loanAllocations/x", "monthlyClosures/2026-07", "snapshots/x",
        "usage/x", "pushSubs/x", "settings/preferences",
        "debts/x/bnpl_plans/p1"
    ];
    const missingBefore = [];
    for (const path of seededPaths) {
        const d = await db.doc(`users/${wipeUid}/${path}`).get();
        if (!d.exists) missingBefore.push(path);
    }
    report("CLEAR ALL DATA fixture: all 15 docs really exist before the wipe",
        missingBefore.length === 0, `missing=${JSON.stringify(missingBefore)}`);

    const clearResp = await fetch(
        `http://${functionsHost}/${projectId}/us-west3/clearMyData`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${wipeSignup.idToken}` },
            body: JSON.stringify({ data: {} })
        }
    ).then(r => r.json()).catch(e => ({ error: String(e) }));

    const leftovers = [];
    for (const path of seededPaths) {
        const d = await db.doc(`users/${wipeUid}/${path}`).get();
        if (d.exists) leftovers.push(path);
    }

    // The sign-in must survive — that is the whole difference from deleteMyAccount.
    let authSurvived = false;
    try {
        await admin.auth().getUser(wipeUid);
        authSurvived = true;
    } catch (e) { authSurvived = false; }

    report("CLEAR ALL DATA (BL-O68): every collection gone, BNPL plan gone, sign-in kept",
        leftovers.length === 0 && authSurvived,
        `leftovers=${JSON.stringify(leftovers)} authSurvived=${authSurvived} resp=${JSON.stringify(clearResp).slice(0, 60)}`);

    try { await admin.auth().deleteUser(wipeUid); } catch (e) { /* already gone */ }

    // ── Scenario 11: BNPL minPayment is refreshed for the NEW month (BL-O41) ───
    //
    // onBNPLPlanWrite computes minPayment as the total falling due in the month it
    // happens to run, and it only fires on a PLAN write. With no nightly job, a
    // provider kept last month's figure into the new month until somebody edited a
    // plan — and debtCalculations feeds that number into the payoff simulation.
    //
    // The fixture below is deliberately "last month's answer": an installment due
    // LAST month, and a minPayment stamped as if the aggregation had run then.
    const { refreshBnplMinimumsForUser } = require("../lib/triggers/bnplTriggers.js");
    const bUid = "qa-bnpl-refresh";
    const bnplNow = new Date();
    const bnplThisMonth = pacificMonth(bnplNow);
    const bnplLastMonth = monthBefore(bnplThisMonth);

    await db.doc(`users/${bUid}/debts/prov`).set({
        id: "prov", name: "Klarna", type: "bnpl", balance: 150, rate: 0,
        minPayment: 75   // stale: what was due LAST month
    });
    await db.doc(`users/${bUid}/debts/prov/bnpl_plans/p1`).set({
        id: "p1", userId: bUid, merchant: "Sofa", totalAmount: 300,
        remainingBalance: 150, status: "active", frequency: "monthly",
        startDate: `${bnplLastMonth}-01`,
        installments: [
            { id: "i1", dueDate: `${bnplLastMonth}-15`, amount: 75, status: "pending" },
            { id: "i2", dueDate: `${bnplThisMonth}-15`, amount: 50, status: "pending" }
        ]
    });
    await sleep(2500);   // let onBNPLPlanWrite settle first

    // Re-stamp the stale value: the plan write above will have set it correctly,
    // and the point of this scenario is the month AFTER that write.
    await db.doc(`users/${bUid}/debts/prov`).update({ minPayment: 75 });
    await sleep(1200);
    const staleBefore = (await db.doc(`users/${bUid}/debts/prov`).get()).data()?.minPayment;

    const correctedCount = await refreshBnplMinimumsForUser(db, bUid, bnplNow);
    const afterRefresh = (await db.doc(`users/${bUid}/debts/prov`).get()).data()?.minPayment;

    // A second run must be a no-op — it only writes when something changed.
    const secondRun = await refreshBnplMinimumsForUser(db, bUid, bnplNow);

    // 125, not 50. This assertion USED to expect 50 — this month's installment
    // alone — which is precisely the BL-O112 bug written down as a test: the 75
    // missed last month stopped being owed the moment the month rolled over.
    // The fixture always had an unpaid last-month installment, so it was already
    // describing arrears; it just expected them to evaporate. Arrears do not
    // expire, so `amountDueNow` carries the 75 forward and adds this month's 50.
    report("BNPL REFRESH (BL-O41 + BL-O112): stale 75 -> 125 (arrears 75 + this month 50), and idempotent",
        staleBefore === 75 && afterRefresh === 125 && correctedCount === 1 && secondRun === 0,
        `before=${staleBefore} after=${afterRefresh} corrected=${correctedCount} secondRun=${secondRun}`);

    // And the aggregate reports the arrears separately, day-accurate, so the UI
    // can say "you are late" rather than only "you owe".
    // Evaluated as at the 1st of THIS month, deliberately, not "now".
    //
    // The fixture's second installment falls on the 15th. Judged against the
    // real today this assertion passes for the first half of the month and
    // fails for the second — which is exactly what happened the first time it
    // ran (overdue came back 125, not 75, on the 24th). `amountDueNow` is
    // date-independent here because both installments fall on or before month
    // end either way; only the arrears split moves, so only it needs pinning.
    const { aggregateBnplPlans } = require("../lib/triggers/bnplTriggers.js");
    const asOfFirst = new Date(`${bnplThisMonth}-01T20:00:00Z`); // midday Pacific
    const agg = aggregateBnplPlans(
        [(await db.doc(`users/${bUid}/debts/prov/bnpl_plans/p1`).get()).data()],
        asOfFirst
    );
    report("BNPL OVERDUE (BL-O112): last month's unpaid 75 is reported as overdue",
        agg.overdueAmount === 75 && agg.amountDueNow === 125,
        `overdue=${agg.overdueAmount} dueNow=${agg.amountDueNow} total=${agg.totalBalance}`);

    await clearFixtureUser(db, bUid);

    // ── Scenario 12: a loan is not repaid by its own disbursement (BL-O107) ──
    //
    // `addLoanAllocation` writes one INCOME row per month carrying
    // `linkedDebtId` — the Deferred Funds widget matches on exactly that pair.
    // The cascade used to read every linked row as a payment regardless of type,
    // so allocating a disbursement across N months wrote the loan down by its
    // own value. Two halves here: the gate that stops it, and the repair that
    // undoes what already happened.
    const lUid = "qa-loan-alloc";
    const lUserRef = db.collection("users").doc(lUid);
    const loanRef = lUserRef.collection("debts").doc("student-loan");

    await loanRef.set({
        id: "student-loan", name: "Student Loan", balance: 12000,
        type: "student_loan", rate: 6.5, minPayment: 0
    });
    await lUserRef.collection("loanAllocations").doc("alloc-1").set({
        id: "alloc-1", debtId: "student-loan", startMonth: "2026-09", endMonth: "2026-10",
        totalAmount: 2000, monthlyAmount: 1000, description: "Autumn disbursement"
    });

    // Two months of disbursement income, exactly as addLoanAllocation writes them.
    await lUserRef.collection("transactions").doc("alloc-tx-1").set({
        id: "alloc-tx-1", amount: 1000, type: "income", category: "Student Loan Income",
        date: "2026-09-01", description: "Autumn disbursement (9/2026)", linkedDebtId: "student-loan"
    });
    await lUserRef.collection("transactions").doc("alloc-tx-2").set({
        id: "alloc-tx-2", amount: 1000, type: "income", category: "Student Loan Income",
        date: "2026-10-01", description: "Autumn disbursement (10/2026)", linkedDebtId: "student-loan"
    });
    await sleep(4000);

    const afterIncome = (await loanRef.get()).data()?.balance;
    report("LOAN GATE (BL-O107): disbursement income leaves the balance alone",
        afterIncome === 12000, `balance=${afterIncome} (expected 12000, pre-fix 10000)`);

    // A real payment still works — the gate must not have disabled the cascade.
    await lUserRef.collection("transactions").doc("loan-payment").set({
        id: "loan-payment", amount: 250, type: "expense", category: "Debt",
        date: "2026-11-01", description: "Loan payment", linkedDebtId: "student-loan"
    });
    const paidOK = await waitFor(async () => (await loanRef.get()).data()?.balance === 11750);
    report("LOAN GATE (BL-O107): an actual payment still reduces the balance",
        paidOK, `balance=${(await loanRef.get()).data()?.balance} (expected 11750)`);

    // ── The repair, on a loan already written down by the old behaviour ──────
    const { auditLoanAllocationDrift } = require("../lib/loanRepair.js");

    // Simulate the damage the old cascade did: 2 × 1000 subtracted.
    await loanRef.update({ balance: 9750 });

    const dry = await auditLoanAllocationDrift(db, lUid, false);
    const dryOK = dry.applied === false
        && dry.totalUnderstated === 2000
        && dry.debts.length === 1
        && dry.debts[0].transactionCount === 2
        && (await loanRef.get()).data()?.balance === 9750;   // dry run writes nothing
    report("LOAN REPAIR (BL-O107): dry run reports 2000 and changes nothing",
        dryOK, `total=${dry.totalUnderstated} balance=${(await loanRef.get()).data()?.balance}`);

    let loanApplyBlocked = false;
    try { await auditLoanAllocationDrift(db, lUid, true); }
    catch (error) { loanApplyBlocked = error.code === 'failed-precondition'; }
    report("LOAN REPAIR: apply is paused and leaves the balance untouched",
        loanApplyBlocked && (await loanRef.get()).data()?.balance === 9750);

    await clearFixtureUser(db, lUid);

    // ── Scenario 13: old-style (embedded) BNPL plans are never erased (BL-O141) ──
    //
    // Two paths overwrite a provider's balance and minPayment from its
    // `bnpl_plans` documents: onBNPLPlanWrite, and the nightly
    // refreshBnplMinimumsForUser. Both counted ACTIVE documents only, so a
    // provider whose plans still live in the old embedded `bnplPlans` array read
    // as owing nothing: the nightly job wrote 300 -> 0, and adding one 200 plan
    // document wrote 300 -> 200. One rule now decides, for three kinds:
    //   no plan documents of any status      -> left alone
    //   mixed: still an ACTIVE embedded plan -> left alone (and logged)
    //   plan documents only                  -> today's aggregate, 0 when all finished
    //
    // The trigger fires only on a plan document, so on that path "no plan
    // documents" is reached by deleting the one a mixed provider had. A
    // plan-documents-only provider that loses its last document still goes to
    // 0, as today: that is a plan delete or a plan move (BL-O108), and keeping
    // the old figure would count a moved plan on both providers.
    //
    // "Left alone" is a non-event, so each trigger step writes a control plan on
    // a plan-documents-only provider too, waits for THAT to land, then waits a
    // little more before reading the provider that must not have moved.
    const kUid = "qa-bnpl-kinds";
    const kNow = new Date();
    const kDue = `${pacificMonth(kNow)}-15`;   // this month
    const kDebt = (id) => db.doc(`users/${kUid}/debts/${id}`);
    const kPlan = (debtId, planId) => db.doc(`users/${kUid}/debts/${debtId}/bnpl_plans/${planId}`);
    const kFigures = async (id) => {
        const d = (await kDebt(id).get()).data() || {};
        return `${d.balance}/${d.minPayment}`;
    };
    // An old-style plan, as the debt document itself carries it.
    const embeddedPlan = (status, remainingBalance) => ({
        id: "old-plan", merchant: "Old Shop", totalAmount: 400, remainingBalance,
        frequency: "monthly", startDate: "2026-01-15", status,
        installments: [
            { id: "o1", dueDate: kDue, amount: 100, status: status === "active" ? "pending" : "paid" },
            { id: "o2", dueDate: "2099-01-15", amount: 100, status: status === "active" ? "pending" : "paid" },
            { id: "o3", dueDate: "2099-02-15", amount: 100, status: status === "active" ? "pending" : "paid" }
        ]
    });
    // A plan document, as addBNPLPlan writes it.
    const planDocument = (id, remainingBalance) => ({
        id, userId: kUid, merchant: "New Shop", totalAmount: remainingBalance, remainingBalance,
        frequency: "monthly", startDate: "2026-01-15", status: "active",
        installments: [{ id: `${id}-i1`, dueDate: kDue, amount: remainingBalance, status: "pending" }]
    });

    // Old style only: the card's nightly reproduction, never any plan document.
    await kDebt("embedded").set({ id: "embedded", name: "Old Klarna", type: "bnpl", balance: 300, rate: 0,
        minPayment: 100, bnplPlans: [embeddedPlan("active", 300)] });
    // Old style, about to gain a plan document: the card's trigger reproduction.
    await kDebt("mixed").set({ id: "mixed", name: "Old Afterpay", type: "bnpl", balance: 300, rate: 0,
        minPayment: 100, bnplPlans: [embeddedPlan("active", 300)] });
    // Plan documents only. Its embedded plan is FINISHED, so it does not count.
    await kDebt("docs").set({ id: "docs", name: "Affirm", type: "bnpl", balance: 0, rate: 0,
        minPayment: 0, bnplPlans: [embeddedPlan("completed", 0)] });
    // Plan documents only, shaped as AddDebtModal creates a provider.
    await kDebt("moved").set({ id: "moved", name: "Zip", type: "bnpl", balance: 0, rate: 0,
        minPayment: 0, bnplPlans: [] });

    // Trigger, step 1: each provider gains one plan document.
    await kPlan("mixed", "m1").set(planDocument("m1", 200));
    await kPlan("docs", "d1").set(planDocument("d1", 200));
    await kPlan("moved", "v1").set(planDocument("v1", 150));
    const kStep1 = await waitFor(async () =>
        (await kFigures("docs")) === "200/200" && (await kFigures("moved")) === "150/150");
    await sleep(3000);   // give a (wrong) write to "mixed" time to appear
    const mixedAfterAdd = await kFigures("mixed");
    report("BNPL KINDS (BL-O141) trigger, mixed: a new 200 plan document leaves the old 300/100 alone",
        kStep1 && mixedAfterAdd === "300/100",
        `mixed=${mixedAfterAdd} (pre-fix 200/200) control=${kStep1}`);

    // Nightly, with the mixed provider still holding its document. Re-stamp its
    // figures first, so this measures the nightly job and not the trigger.
    await kDebt("mixed").update({ balance: 300, minPayment: 100 });
    const kNightly1 = await refreshBnplMinimumsForUser(db, kUid, kNow);
    const embeddedAfterNightly = await kFigures("embedded");
    const mixedAfterNightly = await kFigures("mixed");
    report("BNPL KINDS (BL-O141) nightly, no plan documents: the old-style provider keeps 300/100",
        embeddedAfterNightly === "300/100",
        `embedded=${embeddedAfterNightly} (pre-fix 0/0)`);
    report("BNPL KINDS (BL-O141) nightly, mixed: keeps 300/100, and the run writes nothing",
        mixedAfterNightly === "300/100" && kNightly1 === 0,
        `mixed=${mixedAfterNightly} (pre-fix 200/200) corrected=${kNightly1}`);

    // Trigger, step 2: the mixed provider loses its document again, the
    // documents-only plan finishes, and the last document of "moved" goes.
    await kPlan("mixed", "m1").delete();
    await kPlan("docs", "d1").update({
        status: "completed", remainingBalance: 0,
        installments: [{ id: "d1-i1", dueDate: kDue, amount: 200, status: "paid" }]
    });
    await kPlan("moved", "v1").delete();
    const kStep2 = await waitFor(async () =>
        (await kFigures("docs")) === "0/0" && (await kFigures("moved")) === "0/0");
    await sleep(3000);
    const mixedAfterDelete = await kFigures("mixed");
    report("BNPL KINDS (BL-O141) trigger, back to no plan documents: deleting it still leaves 300/100",
        kStep2 && mixedAfterDelete === "300/100",
        `mixed=${mixedAfterDelete} (pre-fix 0/0) control=${kStep2}`);
    report("BNPL KINDS (BL-O141) trigger, plan documents only: 200/200, then 0/0 when its plan finishes",
        kStep1 && kStep2, `docs=${await kFigures("docs")}`);
    report("BNPL KINDS (BL-O141) trigger, plan documents only: deleting the last document still clears 150 -> 0",
        kStep1 && kStep2, `moved=${await kFigures("moved")}`);

    // Nightly, plan documents only: a stale figure on a provider whose every
    // plan is finished goes to 0, as today, and it is the only write.
    await kDebt("docs").update({ balance: 75, minPayment: 75 });
    const kNightly2 = await refreshBnplMinimumsForUser(db, kUid, kNow);
    const docsAfterNightly = await kFigures("docs");
    report("BNPL KINDS (BL-O141) nightly, plan documents only: stale 75/75 -> 0/0 when every plan is finished",
        docsAfterNightly === "0/0" && kNightly2 === 1,
        `docs=${docsAfterNightly} corrected=${kNightly2}`);

    await clearFixtureUser(db, kUid);

    // ─────────────────────────────────────────────────────────────────────────
    // ACCOUNT-MIRROR RETIREMENT (DEBT_SPEC Part 6 stage 4)
    //
    // Every card used to be saved twice — an account and a debt carrying
    // linkedAccountId. This retires the pair. It DELETES documents and rewrites
    // transactions, so the properties below are the ones that make it safe:
    // the dry run changes nothing, the debt's balance survives a drifted pair,
    // charges get re-pointed, and a second run is a no-op.
    //
    // The re-point is the subtle one. It writes sourceDebtId onto a transaction,
    // and onTransactionWrite would normally read that as a fresh charge and add
    // it to the debt — a charge the debt ALREADY reflects. The repair sets
    // _isRestore so the cascade skips it. If that ever regresses, the balance
    // assertion below moves by the transaction amount and this test says so.
    const { auditAccountMirrors } = require("../lib/accountMirrorRepair.js");
    const mUid = `mirror-${Date.now()}`;
    const mDebtRef = db.doc(`users/${mUid}/debts/card1`);
    const mAcctRef = db.doc(`users/${mUid}/accounts/acct1`);
    const mTxRef = db.doc(`users/${mUid}/transactions/charge1`);

    // A drifted pair: the debt says 500, the stale mirror says 480.
    await mDebtRef.set({ id: "card1", name: "Amex", balance: 500, rate: 20, minPayment: 25, type: "credit_card", linkedAccountId: "acct1" });
    await mAcctRef.set({ id: "acct1", name: "Amex", type: "credit_card", balance: -480 });
    await mTxRef.set({ id: "charge1", amount: 60, type: "expense", category: "Food", date: "2026-08-01", description: "Dinner", sourceAccountId: "acct1", _isRestore: true });
    await sleep(2500);

    const mDry = await auditAccountMirrors(db, mUid, false);
    const mDryOK = mDry.applied === false
        && mDry.pairs.length === 1
        && mDry.pairs[0].drift === 20
        && mDry.hasDrift === true
        && mDry.totalTransactions === 1
        && (await mAcctRef.get()).exists;              // dry run deletes nothing
    report("MIRROR RETIRE: dry run reports the pair, the drift, and deletes nothing",
        mDryOK, `pairs=${mDry.pairs.length} drift=${mDry.pairs[0] && mDry.pairs[0].drift} acctExists=${(await mAcctRef.get()).exists}`);

    let mirrorApplyBlocked = false;
    try { await auditAccountMirrors(db, mUid, true); }
    catch (error) { mirrorApplyBlocked = error.code === 'failed-precondition'; }
    const mDebtAfter = (await mDebtRef.get()).data();
    const mTxAfter = (await mTxRef.get()).data();
    report("MIRROR RETIRE: apply is paused; account, balance and links survive",
        mirrorApplyBlocked && (await mAcctRef.get()).exists && mDebtAfter.balance === 500
        && mDebtAfter.linkedAccountId === 'acct1' && mTxAfter.sourceAccountId === 'acct1'
        && !mTxAfter.sourceDebtId);

    await clearFixtureUser(db, mUid);

    // BL-O218: rules decide admission. A trigger delivered after a close must
    // still apply an already-admitted row, and Admin restore/clear still work.
    const hubHost = process.env.FIREBASE_EMULATOR_HUB;
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(hubHost || '')) throw Error('Local emulator hub required');
    const toggleBackground = async action => {
        const response = await fetch(`http://${hubHost}/functions/${action}BackgroundTriggers`, { method: 'PUT' });
        if (!response.ok) throw Error('Could not control own emulator triggers');
    };
    await toggleBackground('disable');
    const closedUid = 'qa-closed-delivery';
    try {
        const root = db.doc(`users/${closedUid}`);
        const cash = root.collection('accounts').doc('cash');
        const source = root.collection('transactions').doc('admitted');
        await cash.set({ type: 'checking', balance: 500 });
        const before = await source.get();
        await source.set({ date: '2026-07-15', type: 'expense', amount: 50, category: 'Food', sourceAccountId: 'cash' });
        const after = await source.get();
        await root.collection('monthlyClosures').doc('2026-07').set({ status: 'finalized', isClosed: true });
        const { onTransactionWrite } = require('../lib/triggers');
        const event = { params: { userId: closedUid, transactionId: source.id }, data: { before, after } };
        await onTransactionWrite.run(event);
        await onTransactionWrite.run(event);
        report('BL-O218 accepted before close: delayed delivery and retry debit cash exactly once', (await cash.get()).data().balance === 450);
        const restore = root.collection('transactions').doc('restored');
        const restoreBefore = await restore.get();
        await restore.set({ date: '2026-07-15', type: 'expense', amount: 100, sourceAccountId: 'cash', _isRestore: true });
        await onTransactionWrite.run({ params: { userId: closedUid, transactionId: restore.id }, data: { before: restoreBefore, after: await restore.get() } });
        report('BL-O218 Admin restore in a closed month still suppresses money effects and cleans marker',
            (await cash.get()).data().balance === 450 && !(await restore.get()).data()._isRestore);
        const { clearMyData } = require('../lib/account');
        await clearMyData.run({ auth: { uid: closedUid }, data: {} });
        await onTransactionWrite.run(event);
        report('BL-O218 Clear All Data removes closed-month rows; delayed events cannot recreate balances',
            !(await source.get()).exists && !(await cash.get()).exists);
    } finally { await toggleBackground('enable'); }

    const allOK = results.every(Boolean);
    console.log(allOK ? "ALL SCENARIOS PASSED" : "SOME SCENARIOS FAILED");
    process.exit(allOK ? 0 : 1);
})().catch((e) => { console.error("TEST ERROR", e); process.exit(1); });
