// BL-O134 rehearsal: production-shaped legacy data (balances as the ed20de4
// trigger left them, no receipts), then the baseline, then the NEW trigger.
const assert = require('node:assert/strict');
const { test, before, beforeEach, after } = require('node:test');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const admin = require('firebase-admin');
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB']) {
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env[key] || '')) throw Error(`Local ${key} required`);
}
if (!process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw Error('Demo project required');
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = admin.firestore();
const { onTransactionWrite } = require('../lib/triggers');
const { planPaymentBaseline, applyPaymentBaseline } = require('../lib/paymentBaseline');
const hub = `http://${process.env.FIREBASE_EMULATOR_HUB}`;
async function toggle(action) {
    const response = await fetch(`${hub}/functions/${action}BackgroundTriggers`, { method: 'PUT' });
    assert.equal(response.ok, true, 'Own emulator hub must control deterministic event delivery');
}
before(() => toggle('disable'));
after(async () => { await toggle('enable'); await admin.app().delete(); });

const cutoverEnv = 'PAYMENT_BASELINE_EMULATOR_CUTOVER';
const oldCutover = '4102444800:0'; // 2100-01-01, after the emulator writes in the legacy fixtures.
beforeEach(() => { process.env[cutoverEnv] = oldCutover; });

test('the named baseline accepts a dry completeness check', () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'payment-baseline.cjs'),
        '--project', 'demo-purple-planning', '--user', 'fixture-named-empty',
        '--database', 'r0-20261217', '--require-complete',
    ], { encoding: 'utf8', windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.stdout, 'Totals: 1 user(s), 0 skipped, 0 transactions, 0 already had receipts, 0 to create, 0 created, 0 mismatches, 0 after cutover without receipts\n');
    assert.equal(result.status, 0);
});

let sequence = 0;
async function legacyUser(name) {
    const uid = `baseline-${name}-${Date.now()}`;
    const root = db.doc(`users/${uid}`);
    // As the old trigger left them: a $500 loan paid $100 from $1000 cash.
    await root.collection('debts').doc('loan').set({ name: 'Synthetic loan', type: 'loan', balance: 400, minPayment: 50 });
    await root.collection('accounts').doc('cash').set({ name: 'Synthetic cash', type: 'checking', balance: 900 });
    await root.collection('budgets').doc('debt').set({ category: 'Debt', month: '2026-08', spent: 100, limit: 500 });
    const row = { amount: 100, type: 'expense', category: 'Debt', date: '2026-08-01', description: 'Legacy payment', linkedDebtId: 'loan', sourceAccountId: 'cash' };
    await root.collection('transactions').doc('pay').set(row);
    async function write(data, id = 'pay') {
        const ref = root.collection('transactions').doc(id);
        const beforeSnap = await ref.get();
        if (data === null) await ref.delete(); else await ref.set(data);
        return { id: `baseline-event-${++sequence}`, params: { userId: uid, transactionId: id }, data: { before: beforeSnap, after: await ref.get() } };
    }
    const value = async (p, field = 'balance') => (await root.collection(p.split('/')[0]).doc(p.split('/').slice(1).join('/')).get()).data()[field];
    const balances = async () => [await value('debts/loan'), await value('accounts/cash')];
    const baseline = async () => applyPaymentBaseline(db, uid, await planPaymentBaseline(db, uid));
    return { uid, root, row, write, balances, value, baseline };
}

test('legacy edits fail closed until baselined, then move only the difference and reverse exactly', async () => {
    const u = await legacyUser('edit');
    const refused = await u.write({ ...u.row, amount: 120 });
    await assert.rejects(onTransactionWrite.run(refused), /Payment baseline required/);
    await u.write(u.row); // put it back; nothing was applied
    assert.deepEqual(await u.balances(), [400, 900]);

    const plan = await planPaymentBaseline(db, u.uid);
    assert.equal(plan.report.toCreate, 1);
    assert.equal((await u.root.collection('_paymentState').get()).size, 0, 'dry run writes nothing');
    const report = await applyPaymentBaseline(db, u.uid, plan);
    assert.equal(report.created, 1);
    assert.equal(report.fingerprintAfter, report.fingerprintBefore, 'baseline touches nothing but receipts');
    assert.deepEqual(await u.balances(), [400, 900], 'baseline moves no money');

    await onTransactionWrite.run(await u.write({ ...u.row, amount: 150 }));
    assert.deepEqual(await u.balances(), [350, 850]);
    await onTransactionWrite.run(await u.write(null));
    assert.deepEqual(await u.balances(), [500, 1000], 'deleting returns the pre-payment balances');
    await onTransactionWrite.run(refused); // the stale refused event finally retries
    assert.deepEqual(await u.balances(), [500, 1000], 'a late retry cannot re-apply');
});

test('a metadata-only edit after baseline moves no money', async () => {
    const u = await legacyUser('metadata');
    await u.baseline();
    await onTransactionWrite.run(await u.write({ ...u.row, description: 'Renamed' }));
    assert.deepEqual(await u.balances(), [400, 900]);
});

test('duplicate delivery of a post-baseline edit applies once', async () => {
    const u = await legacyUser('duplicate');
    await u.baseline();
    const edit = await u.write({ ...u.row, amount: 130 });
    await Promise.all([onTransactionWrite.run(edit), onTransactionWrite.run(edit)]);
    await onTransactionWrite.run(edit);
    assert.deepEqual(await u.balances(), [370, 870]);
});

test('a legacy invoice deposit: correction and deletion keep invoice and account in step', async () => {
    const u = await legacyUser('invoice');
    const source = u.root.collection('incomeSources').doc('gig');
    const invoice = { id: 'inv', amount: 100, description: 'Synthetic invoice', dueDate: '2026-08-05' };
    const legacy = { ...invoice, status: 'paid', paidDate: '2026-08-05', transactionId: 'deposit' };
    await source.set({ name: 'Synthetic gig', pendingInvoices: [legacy] });
    const row = { amount: 100, type: 'income', category: 'Gig', date: '2026-08-05', description: 'Invoice paid', sourceId: 'gig', linkedInvoiceId: 'inv', sourceAccountId: 'cash' };
    await u.root.collection('transactions').doc('deposit').set(row);
    // The old trigger subtracted the raw amount even for income; that is what happened.
    await u.root.collection('accounts').doc('cash').update({ balance: 800 });
    await u.baseline();
    assert.deepEqual((await source.get()).data().pendingInvoices, [legacy]);
    await onTransactionWrite.run(await u.write({ ...row, amount: 120 }, 'deposit'));
    assert.equal(await u.value('accounts/cash'), 1020, 'old -100 reversed, today\'s +120 deposit applied');
    assert.deepEqual((await source.get()).data().pendingInvoices, [{ ...legacy, paidAmount: 120 }]);
    await onTransactionWrite.run(await u.write(null, 'deposit'));
    assert.equal(await u.value('accounts/cash'), 900);
    assert.deepEqual((await source.get()).data().pendingInvoices, [{ ...invoice, status: 'pending' }]);
});

test('rerun is idempotent, and an existing receipt is preserved and reported, never overwritten', async () => {
    const u = await legacyUser('rerun');
    assert.equal((await u.baseline()).created, 1);
    const second = await u.baseline();
    assert.equal(second.created, 0);
    assert.equal(second.alreadyBaselined, 1);
    const receipt = u.root.collection('_paymentState').doc('tx_pay');
    const stored = (await receipt.get()).data();
    await u.root.collection('transactions').doc('pay').set({ ...u.row, amount: 999 }); // event still pending
    const third = await u.baseline();
    assert.equal(third.created, 0);
    assert.equal(third.receiptMismatches.length, 1);
    assert.deepEqual((await receipt.get()).data().effects, stored.effects);
});

test('a receipt the live trigger writes between dry run and apply wins', async () => {
    const u = await legacyUser('receipt-race');
    const plan = await planPaymentBaseline(db, u.uid);
    const receipt = u.root.collection('_paymentState').doc('tx_pay');
    await receipt.set({ row: null, effects: {}, targetCreatedAt: {}, version: 1, marker: 'live' });
    const report = await applyPaymentBaseline(db, u.uid, plan);
    assert.equal(report.created, 0);
    assert.equal((await receipt.get()).data().marker, 'live');
});

test('a row edited between dry run and apply is skipped, listed, and picked up by a rerun', async () => {
    const u = await legacyUser('race');
    const plan = await planPaymentBaseline(db, u.uid);
    await u.root.collection('transactions').doc('pay').update({ description: 'edited mid-run' });
    const report = await applyPaymentBaseline(db, u.uid, plan);
    assert.equal(report.created, 0);
    assert.deepEqual(report.changedSincePlan, ['pay']);
    assert.equal((await u.baseline()).created, 1);
});

test('a target recreated between dry run and apply is not baselined against the new one', async () => {
    const u = await legacyUser('recreated');
    const plan = await planPaymentBaseline(db, u.uid);
    const loan = u.root.collection('debts').doc('loan');
    const data = (await loan.get()).data();
    await loan.delete(); await loan.set(data);
    const report = await applyPaymentBaseline(db, u.uid, plan);
    assert.deepEqual(report.changedSincePlan, ['pay']);
});

test('BNPL installment payment reverses plan, installment and account; plan drift is reported, not repaired', async () => {
    const u = await legacyUser('bnpl');
    const provider = u.root.collection('debts').doc('klarna');
    await provider.set({ name: 'Synthetic BNPL', type: 'bnpl', balance: 200, minPayment: 0 });
    const installments = [{ id: 'i1', amount: 100, dueDate: '2026-08-01', status: 'paid', paidDate: '2026-08-01' }, { id: 'i2', amount: 100, dueDate: '2026-09-01', status: 'pending' }, { id: 'i3', amount: 100, dueDate: '2026-10-01', status: 'pending' }];
    await provider.collection('bnpl_plans').doc('p1').set({ merchant: 'Shop', totalAmount: 300, remainingBalance: 200, status: 'active', installments, installmentsPaid: 1, frequency: 'monthly', startDate: '2026-08-01', userId: u.uid });
    await provider.collection('bnpl_plans').doc('p2').set({ merchant: 'Drifted', totalAmount: 300, remainingBalance: 250, status: 'active', installments: [], frequency: 'monthly', startDate: '2026-08-01', userId: u.uid });
    const row = { amount: 100, type: 'expense', category: 'BNPL', date: '2026-08-01', description: 'Installment', linkedDebtId: 'klarna', linkedPlanId: 'p1', linkedInstallmentId: 'i1', sourceAccountId: 'cash' };
    await u.root.collection('transactions').doc('bnpl').set(row);
    await u.root.collection('accounts').doc('cash').update({ balance: 800 });

    const report = await u.baseline();
    assert.equal(report.created, 2);
    assert.deepEqual(report.bnplPlanDrift.map(d => d.path.split('/').pop()), ['p2']);
    assert.equal((await provider.collection('bnpl_plans').doc('p2').get()).data().remainingBalance, 250, 'drift is not repaired');

    await onTransactionWrite.run(await u.write(null, 'bnpl'));
    const plan = (await provider.collection('bnpl_plans').doc('p1').get()).data();
    assert.equal(plan.remainingBalance, 300);
    assert.equal(plan.installments[0].status, 'pending');
    assert.equal(await u.value('accounts/cash'), 900);
    assert.equal((await provider.get()).data().balance, 200, 'the provider total belongs to the plan aggregation, not this trigger');
});

test('where the old rule differs, the receipt records what the old trigger did, so a delete undoes it exactly', async () => {
    const u = await legacyUser('legacy-rule');
    // The old trigger subtracted a raw amount for ANY row with sourceAccountId,
    // income included. Today's rule would credit it. The money that moved was -50.
    await u.root.collection('transactions').doc('refund').set({ amount: 50, type: 'income', category: 'Refund', date: '2026-08-02', sourceAccountId: 'cash' });
    await u.root.collection('accounts').doc('cash').update({ balance: 850 });
    const report = await u.baseline();
    assert.deepEqual(report.ruleDifferences.map(d => d.transactionId), ['refund']);
    await onTransactionWrite.run(await u.write(null, 'refund'));
    assert.equal(await u.value('accounts/cash'), 900);
});

test('card mirror: a charge reverses on both the mirror account and its debt', async () => {
    const u = await legacyUser('mirror');
    await u.root.collection('accounts').doc('card-acct').set({ name: 'Card', type: 'credit_card', balance: -300 });
    await u.root.collection('debts').doc('card').set({ name: 'Card', type: 'credit_card', balance: 300, linkedAccountId: 'card-acct' });
    await u.root.collection('transactions').doc('buy').set({ amount: 40, type: 'expense', category: 'Food', date: '2026-08-03', sourceAccountId: 'card-acct' });
    await u.baseline();
    await onTransactionWrite.run(await u.write(null, 'buy'));
    assert.equal(await u.value('accounts/card-acct'), -260);
    assert.equal(await u.value('debts/card'), 260);
});

test('CLI: dry run by default, and --apply refuses inside the quiet window', async () => {
    const u = await legacyUser('cli');
    const script = path.join(__dirname, 'payment-baseline.cjs');
    const run = (...extra) => { try { return { code: 0, out: execFileSync('node', [script, '--project', process.env.GCLOUD_PROJECT, '--user', u.uid, ...extra], { encoding: 'utf8', env: { ...process.env, [cutoverEnv]: oldCutover } }) }; } catch (e) { return { code: e.status, out: e.stdout + e.stderr }; } };
    assert.equal(run().code, 0);
    assert.equal(run('--require-complete').code, 1, 'the deploy gate fails before the baseline');
    assert.equal((await u.root.collection('_paymentState').get()).size, 0);
    const refused = run('--apply');
    assert.equal(refused.code, 1);
    assert.match(refused.out, /quiet window/);
    assert.equal((await u.root.collection('_paymentState').get()).size, 0);
    assert.equal(run('--apply', '--quiet-minutes', '0').code, 0);
    assert.equal((await u.root.collection('_paymentState').get()).size, 1);
    assert.match(run().out, /1 already had receipts, 0 to create/);
    assert.equal(run('--require-complete').code, 0, 'the deploy gate passes after it');
    await u.root.collection('transactions').doc('late').set({ ...u.row, amount: 5 });
    assert.equal(run('--require-complete').code, 1, 'a row written under the old trigger after the baseline blocks the deploy');
    assert.notEqual(run('--all-users').code, 0, '--user and --all-users together are refused');
    assert.throws(() => execFileSync('node', [script, '--project', process.env.GCLOUD_PROJECT], { stdio: 'pipe' }), 'no scope is refused');
    assert.throws(() => execFileSync('node', [script, '--user', u.uid], { stdio: 'pipe' }), 'no project is refused');
});

function stderrMatches(actual, expected) {
    // The standard trace hint belongs to the warning immediately above it.
    const nodeWarning = /^\(node:\d+\) [A-Z][A-Za-z]*Warning: [^\r\n]*(?:\r?\n|$)(?:\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)(?:\r?\n|$))?/gm;
    return actual?.replace(nodeWarning, '') === expected;
}

const incompleteReceiptsStderr = 'Baseline stopped: payment receipts are incomplete\n';
const metadataWarningStderr = '(node:1234) MetadataLookupWarning: received unexpected error = Request failed with status code 401 code = UNKNOWN\n'
    + '(Use `node --trace-warnings ...` to show where the warning was created)\n';

test('CLI stderr: accepts a Node process warning and its trace hint before a fixed refusal', () => {
    assert.equal(stderrMatches(metadataWarningStderr + incompleteReceiptsStderr, incompleteReceiptsStderr), true);
});

test('CLI stderr: rejects an extra non-warning line alongside a Node process warning', () => {
    const stderr = metadataWarningStderr + 'Baseline stopped: extra\n' + incompleteReceiptsStderr;
    assert.equal(stderrMatches(stderr, incompleteReceiptsStderr), false);
});

test('CLI stderr: rejects a malformed Node warning name', () => {
    const stderr = '(node:1234) users/alice/Warning: 42.50\n' + incompleteReceiptsStderr;
    assert.equal(stderrMatches(stderr, incompleteReceiptsStderr), false);
});

test('CLI stderr: rejects an ordinary line containing Warning:', () => {
    const stderr = 'Unexpected Warning: extra stderr\n' + incompleteReceiptsStderr;
    assert.equal(stderrMatches(stderr, incompleteReceiptsStderr), false);
});

test('CLI stderr: rejects a standalone Node trace hint', () => {
    const stderr = '(Use `node --trace-warnings ...` to show where the warning was created)\n' + incompleteReceiptsStderr;
    assert.equal(stderrMatches(stderr, incompleteReceiptsStderr), false);
});

test('CLI: public baseline logs contain totals and fixed refusals only', async () => {
    const uid = 'synthetic-public-scan-user';
    const clearingUid = 'synthetic-clearing-scan-user';
    const transactionId = 'synthetic-diagnostic-transaction';
    const accountId = 'synthetic-diagnostic-account';
    const amount = 71.83;
    const account = db.doc(`users/${uid}/accounts/${accountId}`);
    const transaction = db.doc(`users/${uid}/transactions/${transactionId}`);
    await account.set({ name: 'Synthetic cash', type: 'checking', balance: 500 });
    // Legacy income with a source account took money out. The rule-difference
    // report includes the transaction ID, account path and amount in cents.
    const write = await transaction.set({
        amount, type: 'income', category: 'Synthetic income', sourceAccountId: accountId, date: '2026-08-03',
    });
    await db.doc(`users/${clearingUid}/transactions/synthetic-clearing-transaction`).set({
        amount: 63.24, type: 'expense', category: 'Synthetic expense', date: '2026-08-03',
    });
    await db.doc(`_accountLifecycle/${clearingUid}`).set({ clearing: true });

    const failures = [];
    function check(label, passed) {
        console.info(`${passed ? 'PASS' : 'FAIL'} ${label}`);
        if (!passed) failures.push(label);
    }
    const temp = fs.mkdtempSync(path.join(tmpdir(), 'payment-baseline-cli-'));
    const report = path.join(temp, 'baseline.json');
    const script = path.join(__dirname, 'payment-baseline.cjs');
    const unexpectedMarker = 'synthetic-unexpected-error-detail';
    const totals = created => `Totals: 2 user(s), 1 skipped, 1 transactions, 0 already had receipts, 1 to create, ${created} created, 0 mismatches, 0 after cutover without receipts\n`;
    const markers = [
        [uid, 'scanned user ID'], [clearingUid, 'clearing user ID'],
        [transactionId, 'transaction ID'], [account.path, 'document path'],
        [String(Math.round(amount * 100)), 'diagnostic amount'], [String(amount), 'raw amount'],
        [new Date(write.writeTime.toMillis()).toISOString(), 'transaction write timestamp'],
        [unexpectedMarker, 'unexpected error detail'],
    ];
    try {
        for (const [label, args, code, stdout, stderr] of [
            ['dry run', ['--report', report], 0, totals(0), ''],
            ['quiet window', ['--apply'], 1, totals(0), 'Baseline stopped: transactions were written inside the quiet window\n'],
            ['require complete', ['--require-complete'], 1, totals(0), 'Baseline stopped: payment receipts are incomplete\n'],
            ['apply', ['--apply', '--quiet-minutes', '0'], 0, totals(1), ''],
            ['unexpected error', ['--report', path.join(temp, unexpectedMarker, 'baseline.json')],
                1, '', 'Baseline stopped: an unexpected error (details withheld)\n'],
        ]) {
            const result = spawnSync(process.execPath, [
                script, '--project', process.env.GCLOUD_PROJECT, '--user', uid, '--user', clearingUid, ...args,
            ], { encoding: 'utf8', env: { ...process.env, [cutoverEnv]: oldCutover } });
            check(`${label}: exit ${code}`, !result.error && result.status === code);
            check(`${label}: exact stdout`, result.stdout === stdout);
            check(`${label}: exact stderr`, stderrMatches(result.stderr, stderr));
            for (const [marker, detail] of markers) {
                check(`${label}: no ${detail} in stdout or stderr`, !`${result.stdout}${result.stderr}`.includes(marker));
            }
        }
        const rows = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : [];
        const diagnostic = rows[0]?.ruleDifferences.find(row => row.transactionId === transactionId);
        check('local JSON preserves the diagnostic path and amount', diagnostic?.legacy[account.path] === -7183);
    } finally {
        fs.rmSync(report, { force: true });
        fs.rmdirSync(temp);
    }
    assert.deepEqual(failures, []);
});

const afterCutoverStderr = 'Baseline stopped: transactions after the cutover have no receipt; stop and tell the owner\n';

function setCutoverNear(timestamp, offsetNanoseconds = 0) {
    const nanoseconds = timestamp.nanoseconds + offsetNanoseconds;
    const seconds = timestamp.seconds + Math.floor(nanoseconds / 1e9);
    process.env[cutoverEnv] = `${seconds}:${(nanoseconds + 1e9) % 1e9}`;
}

async function cutoverPayment(name, { database = db, balance = 1000, amount = 100 } = {}) {
    const uid = `baseline-cutover-${name}`;
    const root = database.doc(`users/${uid}`);
    const account = root.collection('accounts').doc('synthetic-cutover-cash');
    const source = root.collection('transactions').doc('synthetic-cutover-payment');
    const receipt = root.collection('_paymentState').doc(`tx_${source.id}`);
    const row = { amount, type: 'expense', category: 'Food', date: '2026-08-04', sourceAccountId: account.id };
    await account.set({ name: 'Synthetic cash', type: 'checking', balance });
    const before = await source.get();
    await source.create(row);
    const after = await source.get();
    const event = { id: `baseline-event-${++sequence}`, params: { userId: uid, transactionId: source.id }, data: { before, after } };
    return { uid, account, source, receipt, row, event };
}

function requireComplete(...uids) {
    const script = path.join(__dirname, 'payment-baseline.cjs');
    const args = uids.flatMap(uid => ['--user', uid]);
    const result = spawnSync(process.execPath, [
        script, '--project', process.env.GCLOUD_PROJECT, ...args, '--require-complete',
    ], { encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
}

test('cutover (a): a post-cutover row with no receipt is counted and never planned', async () => {
    const u = await cutoverPayment('plan');
    setCutoverNear(u.event.data.after.createTime, -1);
    const { report, entries } = await planPaymentBaseline(db, u.uid);
    assert.equal(report.toCreate, 0, 'no receipt planned for the post-cutover row');
    assert.equal(entries.length, 0);
    assert.equal(report.afterCutoverWithoutReceipt, 1);
    assert.ok(!JSON.stringify(report).includes(u.source.id), 'the report counts the row without identifying it');
});

test('cutover (b): baseline leaves a genuine pending create for the trigger to debit exactly once', async () => {
    const u = await cutoverPayment('pending-create');
    assert.equal(u.event.data.before.exists, false);
    assert.equal(u.event.data.after.exists, true);
    assert.equal((await u.receipt.get()).exists, false);
    setCutoverNear(u.event.data.after.createTime, -1);
    const plan = await planPaymentBaseline(db, u.uid);
    await applyPaymentBaseline(db, u.uid, plan);
    const baselineReceipt = (await u.receipt.get()).exists;
    await onTransactionWrite.run(u.event);
    const firstBalance = (await u.account.get()).data().balance;
    await onTransactionWrite.run(u.event);
    const replayBalance = (await u.account.get()).data().balance;
    assert.deepEqual({ plannedEntries: plan.entries.length, baselineReceipt, firstBalance, replayBalance }, {
        plannedEntries: 0, baselineReceipt: false, firstBalance: 900, replayBalance: 900,
    });
});

test('cutover (c): a pre-cutover row still gets the legacy receipt shape and effects', async () => {
    const u = await cutoverPayment('legacy', { balance: 900 });
    setCutoverNear(u.event.data.after.createTime, 1);
    const plan = await planPaymentBaseline(db, u.uid);
    assert.equal(plan.report.toCreate, 1);
    const [entry] = plan.entries;
    assert.equal(entry.transactionId, u.source.id);
    assert.deepEqual(entry.effects, { [u.account.path]: -10000 });
    assert.equal((await applyPaymentBaseline(db, u.uid, plan)).created, 1);
    const { baseline, ...stored } = (await u.receipt.get()).data();
    const { at, ...provenance } = baseline;
    assert.deepEqual(stored, {
        row: entry.row, effects: entry.effects, targetCreatedAt: entry.targetCreatedAt,
        version: 1, invoiceBaselineThrough: entry.updateTime,
    });
    assert.deepEqual(provenance, { source: 'payment-baseline', legacyRules: 'ed20de4' });
    assert.ok(at instanceof admin.firestore.Timestamp);
    assert.equal((await u.account.get()).data().balance, 900);
});

test('cutover (d): createTime equal to the cutover is counted and never planned', async () => {
    const u = await cutoverPayment('equal');
    setCutoverNear(u.event.data.after.createTime);
    const { report, entries } = await planPaymentBaseline(db, u.uid);
    assert.equal(entries.length, 0);
    assert.equal(report.afterCutoverWithoutReceipt, 1);
});

test('cutover (e): an edit after cutover keeps the old row eligible and updates the quiet window', async () => {
    const u = await cutoverPayment('edited', { balance: 900 });
    setCutoverNear(u.event.data.after.createTime, 1);
    const write = await u.source.update({ description: 'Edited after cutover' });
    assert.ok(write.writeTime.valueOf() > u.event.data.after.createTime.valueOf());
    const { report, entries } = await planPaymentBaseline(db, u.uid);
    assert.equal(entries.length, 1);
    assert.ok(entries[0].updateTime.isEqual(write.writeTime));
    assert.equal(report.latestTransactionWrite, new Date(write.writeTime.toMillis()).toISOString());
});

test('cutover (f): the CLI gate reports only totals and the fixed owner refusal for a post-cutover row', async () => {
    const u = await cutoverPayment('cli-post', { amount: 72.31 });
    setCutoverNear(u.event.data.after.createTime, -1);
    const { status, stdout, stderr } = requireComplete(u.uid);
    assert.equal(status, 1);
    assert.equal(stdout, 'Totals: 1 user(s), 0 skipped, 1 transactions, 0 already had receipts, 0 to create, 0 created, 0 mismatches, 1 after cutover without receipts\n');
    assert.ok(stderrMatches(stderr, afterCutoverStderr), stderr);
    for (const marker of [u.uid, u.source.id, u.source.path, u.account.path, String(u.row.amount),
        new Date(u.event.data.after.createTime.toMillis()).toISOString(), 'baseline-apply']) {
        assert.ok(!`${stdout}${stderr}`.includes(marker), `CLI output must not contain ${marker}`);
    }
});

test('cutover (g): apply refuses a post-cutover entry even when all its versions match', async () => {
    const u = await cutoverPayment('apply');
    const plan = await planPaymentBaseline(db, u.uid);
    assert.equal(plan.entries.length, 1);
    const [entry] = plan.entries;
    assert.ok(entry.updateTime.isEqual((await u.source.get()).updateTime));
    assert.deepEqual(entry.targetCreatedAt, { [u.account.path]: (await u.account.get()).createTime });
    setCutoverNear(u.event.data.after.createTime, -1);
    const report = await applyPaymentBaseline(db, u.uid, plan);
    assert.equal(report.created, 0, 'apply must refuse the otherwise valid entry');
    assert.equal((await u.receipt.get()).exists, false);
    assert.equal(report.afterCutoverWithoutReceipt, 1);
    assert.deepEqual(report.changedSincePlan, []);
});

async function mismatchedReceipt(name) {
    const u = await cutoverPayment(name, { balance: 900 });
    await u.receipt.create({ row: null, effects: {}, targetCreatedAt: {}, version: 1 });
    return u.uid;
}

test('cutover (h): the CLI gate still fails for a mismatch alone', async () => {
    const uid = await mismatchedReceipt('cli-mismatch');
    const { status, stdout, stderr } = requireComplete(uid);
    assert.equal(status, 1);
    assert.match(stdout, /1 already had receipts, 0 to create, 0 created, 1 mismatches/);
    assert.ok(stderrMatches(stderr, incompleteReceiptsStderr), stderr);
});

test('cutover (h): the CLI gate emits both fixed refusals in order for mixed users', async () => {
    const mismatchUid = await mismatchedReceipt('cli-mixed-mismatch');
    const u = await cutoverPayment('cli-mixed-post');
    setCutoverNear(u.event.data.after.createTime, -1);
    const { status, stdout, stderr } = requireComplete(u.uid, mismatchUid);
    assert.equal(status, 1);
    assert.equal(stdout, 'Totals: 2 user(s), 0 skipped, 2 transactions, 1 already had receipts, 0 to create, 0 created, 1 mismatches, 1 after cutover without receipts\n');
    assert.ok(stderrMatches(stderr, incompleteReceiptsStderr + afterCutoverStderr), stderr);
});

test('cutover override: a local emulator with a non-demo database uses the production cutover', async () => {
    const database = new admin.firestore.Firestore({ projectId: 'synthetic-baseline-non-demo' });
    try {
        const u = await cutoverPayment('non-demo', { database });
        const { report, entries } = await planPaymentBaseline(database, u.uid);
        assert.equal(entries.length, 0, 'the future test override must be ignored for the non-demo database');
        assert.equal(report.afterCutoverWithoutReceipt, 1);
    } finally {
        await database.terminate();
    }
});
