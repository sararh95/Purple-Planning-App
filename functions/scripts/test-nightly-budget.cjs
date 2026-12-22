const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test, after } = require('node:test');
const { inspect } = require('node:util');

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) {
    throw new Error('Nightly budget tests require a demo project and Firestore emulator');
}
const admin = require('firebase-admin');
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = admin.firestore();
const { reconcileBudgetsDaily, reconcileMyBudgets } = require('../lib/budgets');
const { pacificDateString } = require('../lib/bnplAggregation');
after(() => admin.app().delete());

async function waitForReceipt(receipt, settled, message) {
    const until = Date.now() + 40000;
    while (!settled(await receipt.get()) && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(settled(await receipt.get()), true, message);
}

async function fixture(t, { labels = 'ABC', split = false, extraBudgets = false } = {}) {
    const prefix = `nightly-budget-${randomUUID()}`;
    const accountMarker = `${prefix}-fixture-account`;
    const month = pacificDateString(new Date()).slice(0, 7);
    const [year, monthNumber] = month.split('-').map(Number);
    const previousMonth = new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 7);
    const users = [...labels].map((label, index) => {
        const ref = db.doc(`users/${prefix}-${label}`);
        return {
            label,
            ref,
            amount: (index + 1) * 10,
            account: ref.collection('accounts').doc('cash'),
            expense: ref.collection('transactions').doc('expense'),
            receipt: ref.collection('_paymentState').doc('tx_expense'),
            budgets: Array.from({ length: split && label === 'B' ? 451 : 1 }, (_, i) =>
                ref.collection('budgets').doc(`budget-${String(i + 1).padStart(3, '0')}`)),
        };
    });
    t.after(async () => {
        const cleanup = await Promise.allSettled(users.map(async ({ ref, expense, receipt }) => {
            try {
                if ((await receipt.get()).exists) {
                    await expense.delete();
                    await waitForReceipt(receipt, doc => doc.data()?.row === null, 'Fixture deletion trigger must settle');
                }
            } finally {
                await db.recursiveDelete(ref);
            }
        }));
        const failures = cleanup.filter(result => result.status === 'rejected');
        if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Fixture cleanup failed');
    });

    for (const user of users) {
        if (user.label !== 'C') await user.ref.set({ fixture: true });
        await user.account.set({ name: accountMarker, type: 'checking', balance: 250 });
        await user.expense.set({
            type: 'expense', amount: user.amount, category: 'Food', date: `${month}-01`,
            sourceAccountId: user.account.id,
        });
        // Wait for the real payment trigger before saving deliberately stale totals.
        await waitForReceipt(user.receipt, doc => doc.exists, 'Fixture payment trigger must settle');
        const batch = db.batch();
        for (const ref of user.budgets) {
            const budget = { id: ref.id, category: 'Food', limit: 200, spent: 99 };
            // The healthy sweep also reads the legacy global budget shape, without a month.
            if (!extraBudgets || user.label !== 'C') budget.month = month;
            batch.set(ref, budget);
        }
        if (extraBudgets && user.label === 'A') {
            const past = user.ref.collection('budgets').doc('past');
            const current = user.ref.collection('budgets').doc('already-correct');
            batch.set(past, { id: past.id, category: 'Food', limit: 150, month: previousMonth, spent: 77 });
            batch.set(current, { id: current.id, category: 'Food', limit: 200, month, spent: 10 });
            user.budgets.push(past, current);
        }
        await batch.commit();
        user.before = await db.getAll(...user.budgets, user.expense, user.account);
        assert.equal(user.before.at(-1).get('balance'), 250 - user.amount, 'Fixture account was debited');
    }
    const virtualUser = users.find(user => user.label === 'C').ref;
    assert.equal((await virtualUser.get()).exists, false, 'C has no saved parent document');
    const realList = await db.collection('users').listDocuments();
    assert.ok(realList.some(ref => ref.isEqual(virtualUser)), 'Firestore lists C despite the absent parent');
    return { users, accountMarker };
}

async function runHandler(users, { listFaults = '', transactionFault, listingError, signedIn = false } = {}) {
    const timeline = [];
    const attempts = [];
    const errors = [];
    const summaries = [];
    const marker = `${users[0].ref.id}-injected-read-error`;
    const fault = new Error(marker);
    const budgetPaths = new Map(users.map(user => [`${user.ref.path}/budgets`, user]));
    const originalCollection = db.collection;
    const originalRunTransaction = db.runTransaction;
    const originalError = console.error;
    const originalLog = console.log;
    let active;
    let listCalls = 0;
    let transactionCalls = 0;

    function finish(outcome) {
        timeline.push(`finish ${active.user.label}`);
        active.outcome = outcome;
        active = undefined;
    }

    db.collection = function (path) {
        const collection = originalCollection.call(this, path);
        if (path === 'users') {
            collection.listDocuments = async () => {
                listCalls++;
                if (listingError) throw listingError;
                return users.map(user => user.ref);
            };
        }
        const user = budgetPaths.get(path);
        if (user) {
            const get = collection.get;
            collection.get = async () => {
                assert.equal(active, undefined, `Previous refresh must finish before ${user.label} starts`);
                timeline.push(`start ${user.label}`);
                active = { user, groups: [] };
                attempts.push(active);
                try {
                    if (listFaults.includes(user.label)) throw fault;
                    const budgets = await get.call(collection);
                    active.budgetCount = budgets.size;
                    active.listSucceeded = true;
                    if (budgets.empty) finish('completed');
                    return budgets;
                } catch (error) {
                    active.listError = error;
                    finish('failed');
                    throw error;
                }
            };
        }
        return collection;
    };
    db.runTransaction = async function (update, ...options) {
        transactionCalls++;
        assert.ok(active, 'A budget transaction must belong to a refresh attempt');
        const { groups, budgetCount } = active;
        const group = { reads: [] };
        groups.push(group);
        try {
            const result = await originalRunTransaction.call(this, async transaction => {
                const getAll = transaction.getAll;
                transaction.getAll = async (...refs) => {
                    const paths = refs.map(ref => ref.path);
                    const read = { paths };
                    group.reads.push(read);
                    if (transactionFault && paths.includes(transactionFault.path)) {
                        read.error = fault;
                        throw fault;
                    }
                    return getAll.apply(transaction, refs);
                };
                try {
                    return await update(transaction);
                } finally {
                    transaction.getAll = getAll;
                }
            }, ...options);
            if (groups.length === Math.ceil(budgetCount / 450)) finish('completed');
            return result;
        } catch (error) {
            finish('failed');
            throw error;
        }
    };
    console.error = (...args) => {
        errors.push(args);
        timeline.push(`error ${args[0]}`);
    };
    console.log = (...args) => {
        summaries.push(args);
        timeline.push(`summary ${args[0]}`);
    };

    let rejected;
    let completed = false;
    try {
        if (signedIn) await reconcileMyBudgets.run({ auth: { uid: users[1].ref.id } });
        else await reconcileBudgetsDaily.run({});
        completed = true;
    } catch (error) {
        rejected = error;
    } finally {
        db.collection = originalCollection;
        db.runTransaction = originalRunTransaction;
        console.error = originalError;
        console.log = originalLog;
    }
    return { timeline, attempts, errors, summaries, marker, fault, listCalls, transactionCalls, completed, rejected };
}

function unchanged(after, before) {
    assert.deepEqual(after.data(), before.data(), `${before.ref.path} fields changed`);
    assert.ok(after.updateTime?.isEqual(before.updateTime), `${before.ref.path} update time changed`);
}

async function checkSaved(user, expectedSpends) {
    const saved = await db.getAll(...user.before.map(doc => doc.ref));
    unchanged(saved.at(-2), user.before.at(-2));
    unchanged(saved.at(-1), user.before.at(-1));
    for (const [index, before] of user.before.slice(0, user.budgets.length).entries()) {
        const current = saved[index];
        const expected = expectedSpends[index];
        if (expected === undefined) {
            unchanged(current, before);
        } else {
            assert.equal(current.get('spent'), expected, `${user.label}'s saved ${before.id} spent`);
            assert.deepEqual(current.data(), { ...before.data(), spent: expected }, `${before.ref.path} changed outside spent`);
        }
    }
}

function checkJob(result, users, failing, corrections, accountMarker) {
    assert.equal(result.rejected, undefined, 'Nightly handler must complete normally');
    assert.equal(result.completed, true);
    assert.equal(result.listCalls, 1);
    assert.deepEqual(result.attempts.map(({ user, outcome }) => [user.label, outcome]), users.map(({ label }) =>
        [label, failing.includes(label) ? 'failed' : 'completed']));

    const message = user => `[reconcileBudgetsDaily] Failed for ${user.ref.id}`;
    const summary = `[reconcileBudgetsDaily] ${users.length} users, ${corrections} budgets corrected`;
    const captured = inspect([result.errors, result.summaries], { depth: null });
    assert.equal(captured.includes(result.marker), false, 'Job messages exposed the injected error marker');
    assert.equal(captured.includes(accountMarker), false, 'Job messages exposed the fixture account marker');
    assert.deepEqual(result.errors, users.filter(user => failing.includes(user.label)).map(user => [message(user)]),
        'Exact per-user error arguments');
    assert.deepEqual(result.summaries, [[summary]], 'Exactly one finishing summary');
    assert.deepEqual(result.timeline, [
        ...users.flatMap(user => {
            const events = [`start ${user.label}`, `finish ${user.label}`];
            if (failing.includes(user.label)) events.push(`error ${message(user)}`);
            return events;
        }),
        `summary ${summary}`,
    ], 'Refreshes and messages occur in order');
}

function checkListFault(result, label) {
    const attempt = result.attempts.find(entry => entry.user.label === label);
    assert.equal(attempt?.listError, result.fault, `${label}'s budget-list fault was reached`);
    assert.deepEqual(attempt.groups, [], `${label} made zero budget transaction attempts`);
}

function checkTransactionFault(result, user, expectedGroups) {
    const attempt = result.attempts.find(entry => entry.user === user);
    assert.equal(attempt?.listSucceeded, true, `${user.label}'s budget list succeeded`);
    assert.equal(attempt.groups.length, expectedGroups.length);
    for (const [index, refs] of expectedGroups.entries()) {
        const { reads } = attempt.groups[index];
        assert.ok(reads.length > 0, `Reached group ${index + 1}'s getAll read`);
        for (const read of reads) {
            assert.deepEqual(read.paths, refs.map(ref => ref.path), `Group ${index + 1} budget refs`);
            assert.equal(read.error, index === expectedGroups.length - 1 ? result.fault : undefined,
                `Group ${index + 1} getAll fault`);
        }
    }
}

function reportFaultOutcome(t, result) {
    if (result.rejected === result.fault) t.diagnostic('Handler rejected with the injected Firestore error');
    if (result.completed) t.diagnostic('Handler completed');
}

test('R1 budget-list failure preserves B and still corrects C', async t => {
    const { users, accountMarker } = await fixture(t);
    const [a, b, c] = users;
    const result = await runHandler(users, { listFaults: 'B' });
    reportFaultOutcome(t, result);
    checkListFault(result, 'B');
    await checkSaved(a, [10]);
    await checkSaved(b, []);
    await checkSaved(c, [30]);
    checkJob(result, users, 'B', 2, accountMarker);
});

test('R2 first transaction read failure preserves B and still corrects C', async t => {
    const { users, accountMarker } = await fixture(t);
    const [a, b, c] = users;
    const result = await runHandler(users, { transactionFault: b.budgets[0] });
    reportFaultOutcome(t, result);
    checkTransactionFault(result, b, [b.budgets]);
    await checkSaved(a, [10]);
    await checkSaved(b, []);
    await checkSaved(c, [30]);
    checkJob(result, users, 'B', 2, accountMarker);
});

test('R3 consecutive budget-list failures preserve B and C and still correct D', async t => {
    const { users, accountMarker } = await fixture(t, { labels: 'ABCD' });
    const [a, b, c, d] = users;
    const result = await runHandler(users, { listFaults: 'BC' });
    reportFaultOutcome(t, result);
    checkListFault(result, 'B');
    await checkSaved(a, [10]);
    await checkSaved(b, []);
    await checkSaved(c, []);
    await checkSaved(d, [40]);
    checkListFault(result, 'C');
    checkJob(result, users, 'BC', 2, accountMarker);
});

test('R4 second transaction read failure retains 450 corrections and still corrects C', async t => {
    const { users, accountMarker } = await fixture(t, { split: true });
    const [a, b, c] = users;
    const result = await runHandler(users, { transactionFault: b.budgets[450] });
    reportFaultOutcome(t, result);
    checkTransactionFault(result, b, [b.budgets.slice(0, 450), b.budgets.slice(450)]);
    await checkSaved(a, [10]);
    await checkSaved(b, Array(450).fill(20));
    await checkSaved(c, [30]);
    checkJob(result, users, 'B', 2, accountMarker);
});

test('G1 healthy run handles a legacy global budget and preserves exempt budgets', async t => {
    const { users, accountMarker } = await fixture(t, { extraBudgets: true });
    const result = await runHandler(users);
    for (const user of users) await checkSaved(user, [user.amount]);
    checkJob(result, users, '', 3, accountMarker);
});

test('G2 failed user listing escapes before any refresh or summary', async t => {
    const { users } = await fixture(t);
    const listingError = new Error('Injected user-list error');
    const result = await runHandler(users, { listingError });
    assert.equal(result.rejected, listingError);
    assert.equal(result.listCalls, 1);
    assert.deepEqual(result.attempts, []);
    assert.equal(result.transactionCalls, 0);
    assert.deepEqual(result.summaries, []);
    for (const user of users) await checkSaved(user, []);
});

test('G3 signed-in Refresh still rejects with the original budget-list error', async t => {
    const { users } = await fixture(t);
    const result = await runHandler(users, { listFaults: 'B', signedIn: true });
    assert.equal(result.rejected, result.fault);
    assert.equal(result.listCalls, 0);
    assert.deepEqual(result.attempts.map(attempt => attempt.user.label), ['B']);
    checkListFault(result, 'B');
    for (const user of users) await checkSaved(user, []);
});
