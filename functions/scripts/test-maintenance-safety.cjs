// Synthetic Firestore only. Never permit this test to fall back to a live project.
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const admin = require('firebase-admin');
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) {
    throw new Error('Maintenance tests require a demo project and Firestore emulator');
}
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = admin.firestore();
const { auditLoanAllocationDrift, reconcileLoanAllocations } = require('../lib/loanRepair');
const { auditAccountMirrors, reconcileAccountMirrors } = require('../lib/accountMirrorRepair');
after(() => admin.app().delete());

async function records(uid) {
    const result = {};
    for (const collection of await db.doc(`users/${uid}`).listCollections()) {
        for (const doc of (await collection.get()).docs) result[doc.ref.path] = doc.data();
    }
    return result;
}
const paused = { code: 'failed-precondition' };

async function waitForPaymentReceipt(uid, id) {
    // Let the real asynchronous transaction trigger finish fixture setup before
    // asserting the maintenance call itself made no writes (including receipts).
    const receipt = db.doc(`users/${uid}/_paymentState/tx_${id}`);
    const until = Date.now() + 40000;
    while (!(await receipt.get()).exists && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await receipt.get()).exists, true, 'Fixture payment trigger must settle');
}

test('loan repair retains dry run but rejects apply without changing debts or markers', async () => {
    const uid = `maintenance-loan-${Date.now()}`;
    await db.doc(`users/${uid}/debts/loan`).set({ name: 'Correct new loan', balance: 2000 });
    await db.doc(`users/${uid}/loanAllocations/allocation`).set({ debtId: 'loan' });
    await db.doc(`users/${uid}/transactions/income`).set({ type: 'income', linkedDebtId: 'loan', amount: 2000 });
    await waitForPaymentReceipt(uid, 'income');
    const before = await records(uid);
    const report = await auditLoanAllocationDrift(db, uid, false);
    assert.equal(report.applied, false);
    assert.equal(report.debts.length, 1);
    assert.deepEqual(await records(uid), before);
    await assert.rejects(auditLoanAllocationDrift(db, uid, true), paused);
    await assert.rejects(reconcileLoanAllocations.run({ auth: { uid }, data: { apply: true } }), paused);
    assert.deepEqual(await records(uid), before);
});

test('mirror repair retains dry run but rejects apply without unlinking or deleting records', async () => {
    const uid = `maintenance-mirror-${Date.now()}`;
    await db.doc(`users/${uid}/debts/card`).set({ name: 'Card', type: 'credit_card', balance: 500, linkedAccountId: 'mirror' });
    await db.doc(`users/${uid}/accounts/mirror`).set({ name: 'Card', type: 'credit_card', balance: -500 });
    await db.doc(`users/${uid}/transactions/charge`).set({ type: 'expense', amount: 0, sourceAccountId: 'mirror' });
    await waitForPaymentReceipt(uid, 'charge');
    const before = await records(uid);
    const report = await auditAccountMirrors(db, uid, false);
    assert.equal(report.pairs.length, 1);
    assert.equal(report.applied, false);
    assert.deepEqual(await records(uid), before);
    await assert.rejects(auditAccountMirrors(db, uid, true), paused);
    await assert.rejects(reconcileAccountMirrors.run({ auth: { uid }, data: { apply: true } }), paused);
    assert.deepEqual(await records(uid), before);
});
