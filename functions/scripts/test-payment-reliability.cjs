const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const admin = require('firebase-admin');
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB']) {
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env[key] || '')) throw Error(`Local ${key} required`);
}
if (!process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw Error('Demo project required');
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT, storageBucket: `${process.env.GCLOUD_PROJECT}.appspot.com` });
const db = admin.firestore();
const { onTransactionWrite } = require('../lib/triggers');
const { onBNPLPlanWrite } = require('../lib/triggers/bnplTriggers');
const { reconcileBudgetsForUser } = require('../lib/budgets');
const { clearMyData } = require('../lib/account');
const { findWaitingPayments, waitingPayments } = require('../lib/waitingPayments');
const { clearFixtureUser } = require('./emulator-fixtures.cjs');
const hub = `http://${process.env.FIREBASE_EMULATOR_HUB}`;
async function toggle(action) {
    const response = await fetch(`${hub}/functions/${action}BackgroundTriggers`, { method: 'PUT' });
    assert.equal(response.ok, true, 'Own emulator hub must control deterministic event delivery');
}
before(() => toggle('disable'));
after(async () => { await toggle('enable'); await admin.app().delete(); });

let sequence = 0;

test('Firestore deployment endpoints retain the existing live trigger region', () => {
    assert.deepEqual(onTransactionWrite.__endpoint.region, ['us-west2']);
    assert.deepEqual(onBNPLPlanWrite.__endpoint.region, ['us-west2']);
});

test('BNPL plan write enables retries in its Firestore deployment endpoint', () => {
    assert.equal(onBNPLPlanWrite.__endpoint.eventTrigger.retry, true);
});

test('BNPL plan write rejects when the recount transaction fails', async (t) => {
    const failure = new Error('Synthetic BNPL recount failure');
    t.mock.method(db, 'runTransaction', async () => {
        throw failure;
    });
    const event = { params: { userId: 'bnpl-recount-failure', debtId: 'debt', planId: 'plan' } };

    await assert.rejects(onBNPLPlanWrite.run(event), error => error === failure);
});

test('replaying the last BNPL plan delete leaves the provider balance and minimum at zero', async () => {
    const f = await fixture('last-plan-delete', true);
    const plan = f.debt.collection('bnpl_plans').doc('plan');
    await plan.set({
        userId: f.uid, merchant: 'Synthetic purchase', totalAmount: 500, remainingBalance: 500,
        status: 'active', installments: [{ id: 'i1', amount: 100, dueDate: '2026-09-01', status: 'pending' }],
    });
    const { id, data } = await f.write(null, plan);
    const event = { id, data, params: { userId: f.uid, debtId: f.debt.id, planId: plan.id } };
    const before = (await f.debt.get()).data();
    assert.equal(before.balance, 500);
    assert.equal(before.minPayment, 100);

    for (let delivery = 0; delivery < 2; delivery++) {
        await onBNPLPlanWrite.run(event);
        const { balance, minPayment } = (await f.debt.get()).data();
        assert.equal(balance, 0);
        assert.equal(minPayment, 0);
    }
});

test('fixture cleanup safely ignores queued events and permits reuse of the fixture user', async () => {
    const f = await fixture('cleanup');
    const created = await f.write(f.row);
    await onTransactionWrite.run(created);
    const before = await f.tx.get();
    await clearFixtureUser(db, f.uid);
    const deleted = { id: `event-${++sequence}`, params: created.params, data: { before, after: await f.tx.get() } };
    await assert.doesNotReject(onTransactionWrite.run(deleted));
    await assert.doesNotReject(onTransactionWrite.run(created));
    assert.equal((await f.root.collection('_paymentState').get()).size, 0);
    assert.equal((await f.account.get()).exists, false);

    await f.account.set({ type: 'checking', balance: 1000 });
    await f.debt.set({ type: 'credit_card', balance: 500 });
    await f.budget.set({ category: 'Debt', month: '2026-09', spent: 0, limit: 500 });
    await onTransactionWrite.run(await f.write(f.row));
    await onTransactionWrite.run(deleted);
    assert.deepEqual(await f.balances(), [400, 900, 100]);
});

test('principal and total reconcile atomically through retry and correction', async () => {
    const f = await fixture('principal');
    const row = { ...f.row, amount: 150, principalAmount: 100 };
    const created = await f.write(row);
    await Promise.all([onTransactionWrite.run(created), onTransactionWrite.run(created)]);
    assert.deepEqual(await f.balances(), [400, 850, 150]);
    await onTransactionWrite.run(await f.write({ ...row, principalAmount: 75 }));
    assert.deepEqual(await f.balances(), [425, 850, 150]);
    const correction = await f.write({ ...row, amount: 200, principalAmount: 125 });
    await onTransactionWrite.run(correction);
    assert.deepEqual(await f.balances(), [375, 800, 200]);
    await onTransactionWrite.run(await f.write(null));
    await onTransactionWrite.run(correction);
    assert.deepEqual(await f.balances(), [500, 1000, 0]);
});

test('invoice correction and deletion reconcile its paid state with the deposit', async () => {
    const f = await fixture('invoice');
    const source = f.root.collection('incomeSources').doc('gig');
    const invoice = { id: 'invoice', amount: 100, description: 'Synthetic invoice', dueDate: '2026-09-14' };
    await source.set({ name: 'Synthetic gig', pendingInvoices: [{ ...invoice, status: 'paid', transactionId: 'payment' }] });
    const row = { amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'invoice', sourceAccountId: 'cash' };
    await onTransactionWrite.run(await f.write(row));
    const correction = await f.write({ ...row, amount: 150, date: '2026-09-15' });
    for (const event of [correction, correction]) {
        await onTransactionWrite.run(event);
        assert.equal((await f.account.get()).data().balance, 1150);
        const saved = (await source.get()).data().pendingInvoices[0];
        assert.equal(saved.amount, 100, 'the corrected deposit keeps the billed amount');
        assert.deepEqual(saved, { ...invoice, status: 'paid', paidAmount: 150, paidDate: '2026-09-15', transactionId: 'payment' });
    }
    for (const event of [await f.write(null), correction]) {
        await onTransactionWrite.run(event);
        assert.equal((await f.account.get()).data().balance, 1000);
        assert.deepEqual((await source.get()).data().pendingInvoices[0], { ...invoice, status: 'pending' });
    }
});

test('invoice sums only its matching deposits in cents and follows the latest remaining deposit', async () => {
    const f = await fixture('invoice-multiple-deposits');
    const source = f.root.collection('incomeSources').doc('gig');
    const invoice = { id: 'invoice', amount: 125, description: 'Synthetic invoice', dueDate: '2026-09-14', status: 'pending' };
    const sibling = { ...invoice, id: 'sibling', amount: 42, status: 'paid', paidAmount: 37, paidDate: '2026-09-10', transactionId: 'older-payment' };
    await source.set({ pendingInvoices: [invoice, sibling] });
    const first = { amount: 0.10, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'invoice' };
    const second = { ...first, amount: 0.20, date: '2026-09-15' };
    const later = f.root.collection('transactions').doc('later');
    const assertInvoices = async expected => {
        assert.deepEqual((await source.get()).data().pendingInvoices, [expected, sibling]);
    };
    await onTransactionWrite.run(await f.write(first));
    assert.deepEqual((await source.get()).data().pendingInvoices[1], sibling);
    const laterEvent = await f.write(second, later);
    await onTransactionWrite.run(laterEvent);
    const both = { ...invoice, status: 'paid', paidAmount: 0.30, paidDate: second.date, transactionId: later.id };
    await assertInvoices(both);
    for (const [id, unrelated] of [
        ['other-source', { ...first, sourceId: 'another-gig', amount: 1, date: '2026-09-16' }],
        ['other-invoice', { ...first, linkedInvoiceId: 'another-invoice', amount: 2, date: '2026-09-17' }],
        ['expense', { ...first, type: 'expense', amount: 3, date: '2026-09-18' }],
    ]) {
        await onTransactionWrite.run(await f.write(unrelated, f.root.collection('transactions').doc(id)));
        await assertInvoices(both);
        await onTransactionWrite.run(laterEvent);
        await assertInvoices(both);
    }
    await onTransactionWrite.run(await f.write(null, later));
    await assertInvoices({ ...invoice, status: 'paid', paidAmount: 0.10, paidDate: first.date, transactionId: f.tx.id });
    await onTransactionWrite.run(await f.write(null));
    await assertInvoices(invoice);
});

test('invoice downward corrections keep the billed amount and a zero deposit keeps it paid', async () => {
    const f = await fixture('invoice-downward-corrections');
    const source = f.root.collection('incomeSources').doc('gig');
    const invoice = { id: 'invoice', amount: 100, description: 'Synthetic invoice', dueDate: '2026-09-14', status: 'pending' };
    await source.set({ pendingInvoices: [invoice] });
    const row = { amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'invoice', sourceAccountId: 'cash' };
    for (const [amount, cash] of [[100, 1100], [60, 1060], [0, 1000]]) {
        await onTransactionWrite.run(await f.write({ ...row, amount }));
        assert.equal((await f.account.get()).data().balance, cash);
        assert.deepEqual((await source.get()).data().pendingInvoices[0], {
            ...invoice, status: 'paid', paidAmount: amount, paidDate: row.date, transactionId: f.tx.id,
        });
    }
    await onTransactionWrite.run(await f.write(null));
    assert.equal((await f.account.get()).data().balance, 1000);
    assert.deepEqual((await source.get()).data().pendingInvoices[0], invoice);
});

for (const deleteFirst of [false, true]) test(`invoice create and delete before first reconciliation, delete delivered first=${deleteFirst}`, async () => {
    const f = await fixture(`invoice-fast-delete-${deleteFirst}`);
    const source = f.root.collection('incomeSources').doc('gig');
    await source.set({ name: 'Synthetic gig', pendingInvoices: [{ id: 'invoice', amount: 100, description: 'Synthetic invoice', dueDate: '2026-09-14', status: 'paid', transactionId: 'payment', paidDate: '2026-09-14' }] });
    const created = await f.write({ amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'invoice', sourceAccountId: 'cash' });
    const deleted = await f.write(null);
    if (deleteFirst) await assert.rejects(onTransactionWrite.run(deleted), /baseline required/);
    await onTransactionWrite.run(created);
    await onTransactionWrite.run(deleted);
    await onTransactionWrite.run(created);
    const invoice = (await source.get()).data().pendingInvoices[0];
    assert.equal(invoice.status, 'pending');
    assert.equal(invoice.transactionId, undefined);
    assert.equal((await f.account.get()).data().balance, 1000);
});

for (const deleted of [true, false]) test(`transient invoice relinks reconcile every companion, deleted=${deleted}`, async () => {
    const f = await fixture(`invoice-transient-${deleted}`);
    const source = f.root.collection('incomeSources').doc('gig');
    const a = { id: 'a', amount: 125, description: 'Bill A', dueDate: '2026-09-14', status: 'pending' };
    const b = { id: 'b', amount: 175, description: 'Bill B', dueDate: '2026-09-15', status: 'pending' };
    await source.set({ pendingInvoices: [a, b].map((invoice, index) => ({
        ...invoice, status: 'paid', paidAmount: 75 + index, paidDate: '2026-09-10', transactionId: 'payment',
    })) });
    const row = { amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'a', sourceAccountId: 'cash' };
    const created = await f.write(row);
    const relinked = await f.write({ ...row, linkedInvoiceId: 'b' });
    const last = await f.write(deleted ? null : row);
    await onTransactionWrite.run(created);
    await onTransactionWrite.run(relinked);
    for (const event of [last, relinked]) {
        await onTransactionWrite.run(event);
        const currentA = deleted ? a : { ...a, status: 'paid', paidAmount: 100, paidDate: row.date, transactionId: f.tx.id };
        assert.equal((await f.account.get()).data().balance, deleted ? 1000 : 1100);
        assert.deepEqual((await source.get()).data().pendingInvoices, [currentA, b]);
    }
});

test('invoice move transfers payment fields between bills and an old create leaves the move intact', async () => {
    const f = await fixture('invoice-delivered-move');
    const source = f.root.collection('incomeSources').doc('gig');
    const a = { id: 'a', amount: 125, description: 'Bill A', dueDate: '2026-09-14', status: 'pending' };
    const b = { id: 'b', amount: 175, description: 'Bill B', dueDate: '2026-09-15', status: 'pending' };
    await source.set({ pendingInvoices: [a, b] });
    const row = { amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'a', sourceAccountId: 'cash' };
    const paid = { status: 'paid', paidAmount: 100, paidDate: row.date, transactionId: f.tx.id };
    const created = await f.write(row);
    await onTransactionWrite.run(created);
    assert.equal((await f.account.get()).data().balance, 1100);
    assert.deepEqual((await source.get()).data().pendingInvoices, [{ ...a, ...paid }, b]);
    for (const event of [await f.write({ ...row, linkedInvoiceId: 'b' }), created]) {
        await onTransactionWrite.run(event);
        assert.equal((await f.account.get()).data().balance, 1100);
        assert.deepEqual((await source.get()).data().pendingInvoices, [a, { ...b, ...paid }]);
    }
});

test('invoice companion retry never reapplies money to a recreated account', async () => {
    const f = await fixture('invoice-recreated-account');
    await f.root.collection('incomeSources').doc('gig').set({ pendingInvoices: [{ id: 'invoice', amount: 100, status: 'paid' }] });
    const created = await f.write({ amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'invoice', sourceAccountId: 'cash' });
    await onTransactionWrite.run(created);
    await f.account.delete(); await f.account.set({ name: 'Replacement', type: 'checking', balance: 500 });
    await onTransactionWrite.run(created);
    assert.equal((await f.account.get()).data().balance, 500);
});

test('invoice restore baseline survives cleanup and delayed pre-restore events', async () => {
    const f = await fixture('invoice-restore');
    const source = f.root.collection('incomeSources').doc('gig');
    const invoices = [
        { id: 'a', amount: 100, status: 'paid', transactionId: 'historical', paidAmount: 70, paidDate: '2026-09-10' },
        { id: 'b', amount: 100, status: 'paid', transactionId: 'historical' },
    ];
    await source.set({ pendingInvoices: invoices });
    const row = { amount: 100, type: 'income', category: 'Gig', date: '2026-09-14', sourceId: 'gig', linkedInvoiceId: 'b', sourceAccountId: 'cash' };
    const old = await f.write(row);
    const restored = await f.write({ ...row, linkedInvoiceId: 'a', _isRestore: true });
    await onTransactionWrite.run(restored);
    assert.deepEqual((await source.get()).data().pendingInvoices, invoices);
    const cleanup = { ...restored, data: { before: restored.data.after, after: await f.tx.get() } };
    for (const event of [cleanup, old, restored]) {
        await onTransactionWrite.run(event);
        assert.deepEqual((await source.get()).data().pendingInvoices, invoices);
    }
    assert.equal((await f.account.get()).data().balance, 1000);
    await onTransactionWrite.run(await f.write(null));
    assert.deepEqual((await source.get()).data().pendingInvoices.map(row => row.status), ['pending', 'paid']);
});

test('income deposits, corrections, relinks and deletion apply exactly once', async () => {
    const f = await fixture('income');
    const second = f.root.collection('accounts').doc('second');
    await second.set({ name: 'Synthetic second', type: 'checking', balance: 1000 });
    const row = { amount: 100, type: 'income', category: 'Salary', date: '2026-09-01', sourceAccountId: 'cash' };
    const created = await f.write(row);
    await Promise.all([onTransactionWrite.run(created), onTransactionWrite.run(created)]);
    assert.equal((await f.account.get()).data().balance, 1100);
    const corrected = await f.write({ ...row, amount: 150 });
    await onTransactionWrite.run(corrected);
    await onTransactionWrite.run(created);
    assert.equal((await f.account.get()).data().balance, 1150);
    await onTransactionWrite.run(await f.write({ ...row, amount: 150, sourceAccountId: 'second' }));
    assert.equal((await f.account.get()).data().balance, 1000);
    assert.equal((await second.get()).data().balance, 1150);
    const deleted = await f.write(null);
    await onTransactionWrite.run(deleted);
    await onTransactionWrite.run(corrected);
    assert.equal((await second.get()).data().balance, 1000);
});

test('percent-decoded event parameter cannot redirect the actual transaction document', async () => {
    const f = await fixture('encoded-id');
    const ref = f.root.collection('transactions').doc('payment%252Fid');
    const event = await f.write(f.row, ref);
    event.params.transactionId = decodeURIComponent(ref.id);
    await onTransactionWrite.run(event);
    assert.deepEqual(await f.balances(), [400, 900, 100]);
    assert.equal((await f.root.collection('_paymentState').doc(`tx_${ref.id}`).get()).exists, true);
});

test('overlapping reset is refused until the owning sweep completes', async () => {
    const f = await fixture('overlap');
    const original = db.recursiveDelete;
    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const pause = new Promise(resolve => { release = resolve; });
    db.recursiveDelete = async function (...args) { entered(); await pause; return original.apply(this, args); };
    try {
        const first = clearMyData.run({ auth: { uid: f.uid }, data: {} });
        await started;
        await assert.rejects(clearMyData.run({ auth: { uid: f.uid }, data: {} }), /already running/);
        assert.equal((await db.doc(`_accountLifecycle/${f.uid}`).get()).data().clearing, true);
        release(); await first;
        assert.equal((await db.doc(`_accountLifecycle/${f.uid}`).get()).data().clearing, false);
    } finally { release(); db.recursiveDelete = original; }
});

test('legacy embedded installment keeps its corrected paid date without migrating balances', async () => {
    const f = await fixture('legacy-date', true);
    await f.debt.update({ bnplPlans: [{ id: 'legacy', remainingBalance: 400, installments: [{ id: 'inst', amount: 100, status: 'paid', paidDate: '2026-09-01' }] }] });
    const row = { ...f.row, linkedPlanId: 'legacy', linkedInstallmentId: 'inst' };
    await onTransactionWrite.run(await f.write({ ...row, _isRestore: true }));
    await onTransactionWrite.run(await f.write({ ...row, date: '2026-09-02' }));
    const debt = (await f.debt.get()).data();
    assert.equal(debt.bnplPlans[0].installments[0].paidDate, '2026-09-02');
    assert.equal(debt.bnplPlans[0].remainingBalance, 400);
    const other = f.root.collection('debts').doc('other');
    await other.set({ ...debt, bnplPlans: [{ ...debt.bnplPlans[0] }] });
    await onTransactionWrite.run(await f.write({ ...row, linkedDebtId: 'other', date: '2026-09-03' }));
    assert.equal((await f.debt.get()).data().bnplPlans[0].installments[0].paidDate, '2026-09-02');
    assert.equal((await other.get()).data().bnplPlans[0].installments[0].paidDate, '2026-09-03');
});

test('a recreated target is not credited with the old target payment on reversal', async () => {
    const f = await fixture('recreated-target');
    await onTransactionWrite.run(await f.write(f.row));
    await f.account.delete();
    await f.account.set({ type: 'checking', balance: 2000 });
    await onTransactionWrite.run(await f.write(null));
    assert.equal((await f.account.get()).data().balance, 2000);
});
async function fixture(name, bnpl = false) {
    const uid = `payment-${name}-${Date.now()}`;
    const root = db.doc(`users/${uid}`);
    const debt = root.collection('debts').doc('debt');
    const account = root.collection('accounts').doc('cash');
    const budget = root.collection('budgets').doc('budget');
    const tx = root.collection('transactions').doc('payment');
    await debt.set({ name: 'Synthetic debt', type: bnpl ? 'bnpl' : 'credit_card', balance: 500, rate: 0, minPayment: 100 });
    await account.set({ name: 'Synthetic cash', type: 'checking', balance: 1000 });
    await budget.set({ category: 'Debt', month: '2026-09', spent: 0, limit: 500 });
    const row = { amount: 100, type: 'expense', category: 'Debt', date: '2026-09-01', description: 'Synthetic payment', linkedDebtId: 'debt', sourceAccountId: 'cash' };
    async function write(data, ref = tx) {
        const before = await ref.get();
        if (data === null) await ref.delete(); else await ref.set(data);
        return { id: `event-${++sequence}`, params: { userId: uid, transactionId: ref.id }, data: { before, after: await ref.get() } };
    }
    async function balances() {
        const docs = await db.getAll(debt, account, budget);
        return docs.map((d, i) => d.data()[i === 2 ? 'spent' : 'balance']);
    }
    return { uid, root, debt, account, budget, tx, row, write, balances };
}

test('duplicate and concurrent delivery applies one normal payment exactly once', async () => {
    const f = await fixture('duplicate'); const event = await f.write(f.row);
    await Promise.all([onTransactionWrite.run(event), onTransactionWrite.run(event)]);
    await onTransactionWrite.run(event);
    assert.deepEqual(await f.balances(), [400, 900, 100]);
});

test('update arriving before create converges to the latest transaction, and late events cannot undo deletion', async () => {
    const f = await fixture('order');
    const create = await f.write(f.row);
    const update = await f.write({ ...f.row, amount: 150 });
    // A missing baseline may defer the update, but must not partially apply it.
    try { await onTransactionWrite.run(update); } catch (error) { assert.match(error.message, /baseline/i); }
    await onTransactionWrite.run(create);
    assert.deepEqual(await f.balances(), [350, 850, 150]);
    const deleted = await f.write(null);
    await onTransactionWrite.run(deleted);
    await onTransactionWrite.run(update);
    await onTransactionWrite.run(create);
    assert.deepEqual(await f.balances(), [500, 1000, 0]);
});

test('interrupted processing commits none of the contribution, then retry commits all once', async () => {
    const f = await fixture('interruption'); const event = await f.write(f.row);
    const original = db.runTransaction;
    db.runTransaction = function (callback, ...options) {
        return original.call(this, async t => { await callback(t); throw Error('Synthetic interruption before commit'); }, ...options);
    };
    try { await assert.rejects(onTransactionWrite.run(event), /Synthetic interruption/); }
    finally { db.runTransaction = original; }
    assert.deepEqual(await f.balances(), [500, 1000, 0]);
    await onTransactionWrite.run(event);
    await onTransactionWrite.run(event);
    assert.deepEqual(await f.balances(), [400, 900, 100]);
});

test('full BNPL payment reversal reopens the plan, installment and provider obligation', async () => {
    const f = await fixture('reversal', true);
    const plan = f.debt.collection('bnpl_plans').doc('plan');
    await plan.set({ userId: f.uid, merchant: 'Synthetic purchase', totalAmount: 100, remainingBalance: 100, status: 'active', installmentsPaid: 0, installments: [{ id: 'i1', amount: 100, dueDate: '2026-09-01', status: 'pending' }] });
    const event = await f.write({ ...f.row, linkedPlanId: 'plan', linkedInstallmentId: 'i1' });
    await onTransactionWrite.run(event);
    assert.equal((await plan.get()).data().status, 'completed');
    assert.deepEqual((await plan.get()).data().installments[0].transactionIds, ['payment']);
    const deleted = await f.write(null); await onTransactionWrite.run(deleted);
    await onBNPLPlanWrite.run({ params: { userId: f.uid, debtId: 'debt', planId: 'plan' } });
    const state = (await plan.get()).data();
    assert.equal(state.remainingBalance, 100); assert.equal(state.status, 'active');
    assert.equal(state.installmentsPaid, 0); assert.equal(state.installments[0].status, 'pending');
    assert.equal((await f.debt.get()).data().balance, 100);
    assert.equal((await f.debt.get()).data().minPayment, 100);
    await onTransactionWrite.run(deleted);
    assert.equal((await plan.get()).data().remainingBalance, 100);
});

test('unbaselined historical edits fail closed instead of guessing already-applied money', async () => {
    const f = await fixture('historical'); await f.write(f.row);
    await f.debt.update({ balance: 400 }); await f.account.update({ balance: 900 }); await f.budget.update({ spent: 100 });
    const edited = await f.write({ ...f.row, amount: 150 });
    await assert.rejects(onTransactionWrite.run(edited), /baseline/i);
    assert.deepEqual(await f.balances(), [400, 900, 100]);
});

test('moving a payment between debts restores the old target and charges the new target once', async () => {
    const f = await fixture('move'); const other = f.root.collection('debts').doc('other');
    await other.set({ type: 'credit_card', balance: 800 });
    await onTransactionWrite.run(await f.write(f.row));
    const moved = await f.write({ ...f.row, linkedDebtId: 'other' });
    await onTransactionWrite.run(moved); await onTransactionWrite.run(moved);
    assert.deepEqual(await f.balances(), [500, 900, 100]);
    assert.equal((await other.get()).data().balance, 700);
});

test('zero-clamped balance retains excess contribution so reversal loses no money', async () => {
    const f = await fixture('clamp'); await f.debt.update({ type: 'loan', balance: 50 });
    const paid = await f.write(f.row); await onTransactionWrite.run(paid);
    assert.equal((await f.debt.get()).data().balance, 0);
    await onTransactionWrite.run(await f.write(null));
    assert.deepEqual(await f.balances(), [50, 1000, 0]);
});

test('card overpayment exposes credit and reverses exactly after duplicate delivery and edit', async () => {
    const f = await fixture('credit'); await f.debt.update({ balance: 50 });
    const paid = await f.write(f.row);
    await Promise.all([onTransactionWrite.run(paid), onTransactionWrite.run(paid)]);
    assert.deepEqual(await f.balances(), [-50, 900, 100]);
    await onTransactionWrite.run(await f.write({ ...f.row, amount: 125 }));
    assert.deepEqual(await f.balances(), [-75, 875, 125]);
    await onTransactionWrite.run(await f.write(null));
    assert.deepEqual(await f.balances(), [50, 1000, 0]);
});

test('a missing target never receives a reversal for money that was not applied', async () => {
    const f = await fixture('missing'); await f.account.delete();
    await onTransactionWrite.run(await f.write(f.row));
    await f.account.set({ name: 'New account', type: 'checking', balance: 1000 });
    await onTransactionWrite.run(await f.write(null));
    assert.equal((await f.account.get()).data().balance, 1000);
});

test('clearing data prevents delayed events from recreating receipts and permits new payments after reset', async () => {
    const f = await fixture('clear'); const event = await f.write(f.row);
    await onTransactionWrite.run(event);
    await clearMyData.run({ auth: { uid: f.uid }, data: {} });
    await onTransactionWrite.run(event);
    assert.equal((await f.root.collection('_paymentState').get()).size, 0);
    await f.account.set({ type: 'checking', balance: 1000 });
    await f.debt.set({ type: 'credit_card', balance: 500 });
    await onTransactionWrite.run(await f.write(f.row));
    assert.equal((await f.account.get()).data().balance, 900);
    assert.equal((await f.debt.get()).data().balance, 400);
});

test('budget reconciliation before delayed trigger does not count the same payment again', async () => {
    const f = await fixture('budget-order'); const event = await f.write(f.row);
    await reconcileBudgetsForUser(db, f.uid, new Date(2026, 8, 10));
    assert.equal((await f.budget.get()).data().spent, 100);
    await onTransactionWrite.run(event);
    assert.deepEqual(await f.balances(), [400, 900, 100]);
});

test('card purchase and checking-funded payment conserve net worth through correction and deletion', async () => {
    const f = await fixture('conservation');
    const chargeRef = f.root.collection('transactions').doc('charge');
    const charge = await f.write({ amount: 100, type: 'expense', sourceDebtId: 'debt', date: '2026-09-01', category: 'Shopping' }, chargeRef);
    await onTransactionWrite.run(charge);
    assert.deepEqual(await f.balances(), [600, 1000, 0]); // Net worth 400.
    const payment = await f.write({ ...f.row, amount: 200 });
    await onTransactionWrite.run(payment); await onTransactionWrite.run(payment);
    assert.deepEqual(await f.balances(), [400, 800, 200]); // Still 400.
    await onTransactionWrite.run(await f.write({ ...f.row, amount: 150 }));
    assert.deepEqual(await f.balances(), [450, 850, 150]);
    await onTransactionWrite.run(await f.write(null));
    assert.deepEqual(await f.balances(), [600, 1000, 0]);
    await onTransactionWrite.run(await f.write(null, chargeRef));
    assert.deepEqual(await f.balances(), [500, 1000, 0]);
});

for (const type of ['credit_card', 'loan']) for (const reverse of [false, true]) test(`two separate payments crossing zero, ${type}, delivery reversed=${reverse}`, async () => {
    const f = await fixture(`separate-${type}-${reverse}`); await f.debt.update({ type, balance: 50 });
    const second = f.root.collection('transactions').doc('second');
    const firstEvent = await f.write({ ...f.row, amount: 40 });
    const secondEvent = await f.write({ ...f.row, amount: 30 }, second);
    for (const event of reverse ? [secondEvent, firstEvent] : [firstEvent, secondEvent]) await onTransactionWrite.run(event);
    assert.deepEqual(await f.balances(), [type === 'credit_card' ? -20 : 0, 930, 70]);
    await onTransactionWrite.run(await f.write(null));
    assert.deepEqual(await f.balances(), [20, 970, 30]);
    await onTransactionWrite.run(await f.write(null, second));
    assert.deepEqual(await f.balances(), [50, 1000, 0]);
});

// BL-O448: a typed balance waits until no payment can still change it.
const waitingFor = (f, kind = 'debts', id = 'debt', now) => findWaitingPayments(db, f.uid, kind, id, now);
const none = { saved: 0, deleted: 0 };

test('a new, a changed and a deleted payment wait until they are counted', async () => {
    const f = await fixture('waiting');
    assert.deepEqual(await waitingFor(f), none);
    for (const [row, expected] of [[f.row, { saved: 1, deleted: 0 }], [{ ...f.row, amount: 150 }, { saved: 1, deleted: 0 }], [null, { saved: 0, deleted: 1 }]]) {
        const event = await f.write(row);
        assert.deepEqual([await waitingFor(f), await waitingFor(f, 'accounts', 'cash')], [expected, expected]);
        await onTransactionWrite.run(event);
        assert.deepEqual([await waitingFor(f), await waitingFor(f, 'accounts', 'cash')], [none, none]);
    }
    assert.deepEqual(await f.balances(), [500, 1000, 0]);
});

test('a waiting payment holds only the balances that it can change', async () => {
    const f = await fixture('waiting-other');
    await f.root.collection('debts').doc('other').set({ name: 'Other', type: 'loan', balance: 50 });
    await f.root.collection('accounts').doc('savings').set({ name: 'Savings', type: 'savings', balance: 50 });
    await f.write(f.row);
    assert.deepEqual([await waitingFor(f, 'debts', 'other'), await waitingFor(f, 'accounts', 'savings')], [none, none]);
    const other = await fixture('waiting-user');
    assert.deepEqual(await waitingFor(other), none);
});

test('a charge on a card, a linked account and a payment that moved away wait too', async () => {
    const f = await fixture('waiting-links');
    await f.root.collection('accounts').doc('mirror').set({ name: 'Card account', type: 'credit_card', balance: -500 });
    await f.debt.update({ linkedAccountId: 'mirror' });
    await f.root.collection('debts').doc('other').set({ name: 'Other', type: 'loan', balance: 500 });
    const charge = await f.write({ amount: 20, type: 'expense', category: 'Food', date: '2026-09-01', description: 'Charge', sourceDebtId: 'debt' }, f.root.collection('transactions').doc('charge'));
    assert.deepEqual(await waitingFor(f), { saved: 1, deleted: 0 });
    await onTransactionWrite.run(charge);
    const paid = await f.write(f.row);
    assert.deepEqual(await waitingFor(f, 'accounts', 'mirror'), { saved: 1, deleted: 0 });
    await onTransactionWrite.run(paid);
    const fromMirror = await f.write({ amount: 5, type: 'expense', category: 'Food', date: '2026-09-01', description: 'From account', sourceAccountId: 'mirror' }, f.root.collection('transactions').doc('mirrored'));
    assert.deepEqual(await waitingFor(f), { saved: 1, deleted: 0 });
    await onTransactionWrite.run(fromMirror);
    assert.deepEqual([await waitingFor(f), await waitingFor(f, 'accounts', 'mirror')], [none, none]);
    const moved = await f.write({ ...f.row, linkedDebtId: 'other' });
    assert.deepEqual([await waitingFor(f), await waitingFor(f, 'debts', 'other')], [{ saved: 1, deleted: 0 }, { saved: 1, deleted: 0 }]);
    await onTransactionWrite.run(moved);
    assert.deepEqual([await waitingFor(f), await waitingFor(f, 'debts', 'other')], [none, none]);
});

test('a text change does not wait, and a payment that was never counted holds a balance for 15 minutes only', async () => {
    const f = await fixture('waiting-old');
    await onTransactionWrite.run(await f.write(f.row));
    await f.write({ ...f.row, description: 'New words' });
    assert.deepEqual(await waitingFor(f), none);
    await f.write({ ...f.row, amount: 150 });
    const saved = (await f.tx.get()).updateTime.toMillis();
    assert.deepEqual(await waitingFor(f, 'debts', 'debt', saved + 14 * 60000), { saved: 1, deleted: 0 });
    assert.deepEqual(await waitingFor(f, 'debts', 'debt', saved + 15 * 60000), none);
});

test('waitingPayments answers only the signed-in person, for a debt or an account, and writes nothing', async () => {
    const f = await fixture('waiting-call'); await f.write(f.row);
    const auth = { uid: f.uid };
    await assert.rejects(waitingPayments.run({ data: { kind: 'debts', id: 'debt' } }), { code: 'unauthenticated' });
    for (const data of [undefined, {}, { kind: 'goals', id: 'debt' }, { kind: 'debts', id: '' }, { kind: 'debts', id: 'a/b' }, { kind: 'debts', id: 7 }]) {
        await assert.rejects(waitingPayments.run({ auth, data }), { code: 'invalid-argument' });
    }
    assert.deepEqual(await waitingPayments.run({ auth, data: { kind: 'debts', id: 'debt' } }), { saved: 1, deleted: 0 });
    assert.deepEqual(await f.balances(), [500, 1000, 0]);
    assert.equal((await f.root.collection('_paymentState').get()).size, 0);
});
