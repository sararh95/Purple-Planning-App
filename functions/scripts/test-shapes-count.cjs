'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');

const project = 'demo-purple-planning';
const live = 'fixture-shapes-live-uid';
const leftover = 'fixture-shapes-subcollections-uid';
const deleted = 'fixture-shapes-deleted-debt-uid';
const cli = path.join(__dirname, 'shapes-count.cjs');
const publicLog = path.join(__dirname, 'public-log.cjs');
const allUsers = ['--project', project, '--all-users'];
const unexpected = 'Shapes count stopped: an unexpected error (details withheld)';

const expected = [
    ['F1', 1, 2], ['F2', 1, 0], ['F3', 0, 2], ['F4', 1, 2],
    ['S1', 2, 4], ['S1b', 1, 2], ['S1c', 1, 2],
    ['S2', 1, 2], ['S2b', 1, 2], ['S2c', 1, 2], ['S3', 1, 0],
    ['S4', 1, 2], ['S5', 1, 2], ['S5b', 1, 2], ['S6', 1, 2], ['S6b', 1, 2], ['S7', 2, 5],
    ['D1', 0, 1], ['D2', 1, 0], ['D3', 0, 1], ['D4', 1, 0], ['D5', 0, 1],
    ['D6', 0, 1], ['D7', 1, 0], ['D8', 0, 1], ['D9', 0, 1], ['D-blocked', 2, 4], ['D-closed', 1, 0],
    ['R1a', 0, 0], ['R1a2', 0, 0], ['R1b', 1, 2], ['R1b2', 1, 2], ['R2', 0, 0], ['R2b', 0, 0],
    ['R3a', 1, 2], ['R3e', 1, 2], ['R3b', 1, 2], ['R3c-debt', 1, 2], ['R3c-account', 1, 2],
    ['R3c-plan', 1, 2], ['R3d', 0, 1],
].map(([id, accounts, leftovers]) => `Shapes: ${id}: accounts ${accounts}, leftovers ${leftovers}\n`).join('');

function loopback(name) {
    const host = process.env[name];
    assert.match(host ?? '', /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/, `${name} must be local`);
    return `http://${host}`;
}

async function emulatorRequest(url, method, description) {
    const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(15000) });
    assert.equal(response.ok, true, `${description} returned HTTP ${response.status}`);
}

async function seed(db, auth, Timestamp) {
    const batch = db.batch();
    const privateValues = new Set([live, leftover, deleted]);
    function set(ref, data) {
        batch.set(db.doc(ref), data);
        privateValues.add(ref).add(ref.split('/').at(-1));
    }

    await auth.createUser({ uid: live, email: 'fixture-shapes@example.invalid' });
    set(`users/${live}`, { displayName: 'Fixture Shapes' });
    for (const uid of [live, leftover, deleted]) {
        const user = `users/${uid}`;
        set(`_accountLifecycle/${uid}`, { clearing: true });
        set(`${user}/maintenance/accountMirrorRepair`, { done: true });
        set(`${user}/maintenance/loanAllocationRepair`, { done: true });
        set(`${user}/budgets/fixture-undated-budget`, {});
        set(`${user}/debts/fixture-in-school`, { type: 'student_loan', studentLoanDetails: { status: 'in_school' } });
        set(`${user}/debts/fixture-in-grace`, { type: 'student_loan', studentLoanDetails: { status: 'grace' } });
    }

    for (const [uid, receiptTx, planCount] of [[live, 'fixture-date-2', 1], [leftover, 'fixture-date-3', 2]]) {
        const user = `users/${uid}`;
        const effects = {};
        set(`${user}/accounts/fixture-credit-account`, { type: 'credit_card' });
        for (let i = 1; i <= planCount; i++) {
            const card = `${user}/debts/fixture-credit-${i}`;
            const loan = `${user}/debts/fixture-loan-${i}`;
            const bnpl = `${user}/debts/fixture-bnpl-${i}`;
            set(card, { linkedAccountId: 'fixture-credit-account', type: 'credit_card', balance: 0 });
            set(loan, { linkedAccountId: 'fixture-missing-account', type: 'loan', balance: 0, bnplPlans: 'legacy-value' });
            set(bnpl, {
                type: 'bnpl',
                bnplPlans: [{ id: 'fixture-embedded-plan', status: 'active', totalAmount: 40, remainingBalance: 30 }],
            });
            set(`${bnpl}/bnpl_plans/fixture-plan-doc`, {
                userId: 'fixture-stale-plan-owner', status: 'active', totalAmount: 60, remainingBalance: 24,
            });
            effects[card] = -170;
            effects[loan] = -230;
        }
        set(`${user}/_paymentState/tx_${receiptTx}`, { baseline: { source: 'payment-baseline' }, effects });
    }

    set(`users/${deleted}/debts/fixture-deleted-debt/bnpl_plans/fixture-orphan-plan`, { userId: deleted });
    set(`users/${live}/monthlyClosures/2022-03`, { status: 'finalized' });

    const payment = {
        type: 'expense', sourceAccountId: 'fixture-credit-account', linkedPlanId: 'fixture-embedded-plan', amount: 5.4321,
    };
    const badLinks = {
        sourceAccountId: 'fixture-tx-missing-account', linkedDebtId: 'fixture-tx-missing-debt', linkedPlanId: 'fixture-tx-missing-plan',
    };
    const dateRows = [
        [leftover, { ...badLinks }],
        [live, { ...payment, linkedDebtId: 'fixture-bnpl-1', date: '2022-03-17' }],
        [leftover, { ...payment, linkedDebtId: 'fixture-bnpl-1', date: '2021-08' }],
        [live, { ...badLinks, date: '2020-12-05T19:20:21.123Z' }],
        [leftover, { ...badLinks, date: '12/05/2020' }],
        [leftover, { ...payment, linkedDebtId: 'fixture-bnpl-2', date: 'odd-date' }],
        [live, { date: Timestamp.fromMillis(1612137600123) }],
        [leftover, { date: 1620100800432 }],
        [leftover, { date: { old: 'fixture-date-object' } }],
    ];
    dateRows.forEach(([uid, data], index) => {
        set(`users/${uid}/transactions/fixture-date-${index + 1}`, { merchant: 'Fixture Shapes Merchant', ...data });
        if (typeof data.date === 'string' || typeof data.date === 'number') privateValues.add(String(data.date));
    });
    set('fixtureOtherRoot/fixture-other-owner/transactions/fixture-outside-users', { date: '2000-01-01' });
    await batch.commit();
    for (const value of [
        'Fixture Shapes Merchant', 'fixture-shapes@example.invalid', '5.4321', '1612137600123', 'fixture-date-object',
        ...Object.values(badLinks), 'fixture-stale-plan-owner', 'fixture-embedded-plan',
    ]) privateValues.add(value);
    return privateValues;
}

async function fingerprint(db, auth) {
    const documents = [];
    async function visit(collection) {
        for (const ref of await collection.listDocuments()) {
            const doc = await ref.get();
            if (doc.exists) documents.push([ref.path, doc.data(), doc.updateTime.seconds, doc.updateTime.nanoseconds]);
            for (const child of await ref.listCollections()) await visit(child);
        }
    }
    for (const collection of await db.listCollections()) await visit(collection);
    documents.sort(([a], [b]) => a.localeCompare(b));

    const users = [];
    let pageToken;
    do {
        const page = await auth.listUsers(1000, pageToken);
        users.push(...page.users.map(user => user.toJSON()));
        pageToken = page.pageToken;
    } while (pageToken);
    users.sort((a, b) => a.uid.localeCompare(b.uid));

    const stable = JSON.stringify({ documents, users }, (_key, value) => {
        return value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
            : value;
    });
    return createHash('sha256').update(stable).digest('hex');
}

function withTemp(callback) {
    const directory = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), 'shapes-fixture-'));
    try {
        return callback(directory);
    } finally {
        for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file));
        fs.rmdirSync(directory);
    }
}

function run(args, { wrapped = false, preload, env = {} } = {}) {
    const childEnv = { ...process.env };
    delete childEnv.GOOGLE_APPLICATION_CREDENTIALS;
    delete childEnv.NODE_DEBUG;
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete childEnv[key];
        else childEnv[key] = value;
    }
    const command = [...(preload ? ['--require', preload] : []), cli, ...args];
    function invoke(argv) {
        const child = spawnSync(process.execPath, argv, { env: childEnv, encoding: 'utf8', timeout: 30000, windowsHide: true });
        assert.ifError(child.error);
        assert.equal(child.signal, null);
        return child;
    }
    if (!wrapped) return invoke(command);
    return withTemp(directory => {
        childEnv.RUNNER_TEMP = directory;
        return invoke([publicLog, '--step', 'shapes', '--', process.execPath, ...command]);
    });
}

function assertResult(result, stdout, status, allowSdkWarning = false) {
    assert.equal(result.stdout, stdout, 'CLI stdout must equal the complete expected output');
    assert.equal(result.status, status);
    const warning = /^\(node:[0-9]+\) MetadataLookupWarning: .*$/;
    const hint = '(Use `node --trace-warnings ...` to show where the warning was created)';
    const lines = result.stderr.replace(/\r\n/g, '\n').split('\n');
    if (lines.at(-1) === '') lines.pop();
    if (allowSdkWarning) {
        const warnings = lines.filter(line => warning.test(line));
        assert.ok(lines.every(line => warning.test(line) || line === hint), 'stderr contains only SDK warnings');
        assert.ok(!lines.includes(hint) || warnings.length > 0, 'a warning must accompany the trace hint');
    } else {
        assert.equal(result.stderr, '');
    }
}

test('shapes count against isolated Firestore and Auth emulators', async t => {
    const firestore = loopback('FIRESTORE_EMULATOR_HOST');
    const authServer = loopback('FIREBASE_AUTH_EMULATOR_HOST');
    const hub = loopback('FIREBASE_EMULATOR_HUB');
    assert.equal(process.env.GCLOUD_PROJECT, project);
    assert.ok(project.startsWith('demo-'));

    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore, Timestamp } = require('firebase-admin/firestore');
    const { getAuth } = require('firebase-admin/auth');
    const app = initializeApp({ projectId: project });
    const db = getFirestore(app);
    const auth = getAuth(app);
    let triggersDisabled = false;
    try {
        await emulatorRequest(`${hub}/functions/disableBackgroundTriggers`, 'PUT', 'Disable emulator triggers');
        triggersDisabled = true;
        await emulatorRequest(`${firestore}/emulator/v1/projects/${project}/databases/(default)/documents`, 'DELETE', 'Clear Firestore emulator');
        await emulatorRequest(`${authServer}/emulator/v1/projects/${project}/accounts`, 'DELETE', 'Clear Auth emulator');
        const privateValues = await seed(db, auth, Timestamp);

        await t.test('counts all 41 rows, including a plan under a deleted debt and legacy date values', () => {
            assertResult(run(allUsers), expected, 0, true);
        });

        await t.test('leaves every Firestore document and Auth user unchanged', async () => {
            const before = await fingerprint(db, auth);
            assertResult(run(allUsers), expected, 0, true);
            assert.equal(await fingerprint(db, auth), before, 'the CLI changed emulator data');
        });

        await t.test('prints only counts directly and through the public log', () => {
            const direct = run(allUsers);
            for (const value of privateValues) {
                assert.ok(!direct.stdout.includes(value) && !direct.stderr.includes(value), 'the CLI disclosed fixture data');
            }
            assertResult(direct, expected, 0, true);
            assertResult(run(allUsers, { wrapped: true }), expected, 0);
        });

        await t.test('prints only a fixed refusal when candidate formatting fails after counting', () => {
            withTemp(directory => {
                const preload = path.join(directory, 'fail-format.cjs');
                const candidates = require.resolve('../lib/repairCandidates');
                fs.writeFileSync(preload, `require(${JSON.stringify(candidates)}).formatCandidates = () => { throw new Error('fixture-private-error'); };`);
                assertResult(run(allUsers, { preload }), `${unexpected}\n`, 1, true);
                assertResult(run(allUsers, { preload, wrapped: true }), `${unexpected}\nshapes: failed (exit 1)\n`, 1);
            });
        });

        await t.test('requires a project', () => {
            assertResult(run(['--all-users']), 'Shapes count stopped: --project is required\n', 1);
        });

        await t.test('refuses a non-demo project with emulators configured', () => {
            assertResult(run(['--project', 'fixture-non-demo', '--all-users']), 'Shapes count stopped: the emulator needs a demo- project\n', 1);
        });

        await t.test('refuses a key for another project before contacting an SDK', () => {
            withTemp(directory => {
                const key = path.join(directory, 'fixture-key.json');
                fs.writeFileSync(key, JSON.stringify({ project_id: 'demo-fixture-other' }));
                assertResult(run(allUsers, { env: {
                    FIRESTORE_EMULATOR_HOST: undefined,
                    FIREBASE_AUTH_EMULATOR_HOST: undefined,
                    GOOGLE_APPLICATION_CREDENTIALS: key,
                } }), 'Shapes count stopped: the credentials are for another project\n', 1);
            });
        });

        await t.test('refuses Firestore emulator without Auth emulator', () => {
            assertResult(run(allUsers, { env: { FIREBASE_AUTH_EMULATOR_HOST: undefined } }),
                'Shapes count stopped: the Firestore and Auth emulator settings disagree\n', 1);
        });

        await t.test('refuses an explicit default database through the public log', () => {
            assertResult(run([...allUsers, '--database', '(default)'], { wrapped: true }),
                'Shapes count stopped: the database name is not allowed\nshapes: failed (exit 1)\n', 1);
        });
    } finally {
        try {
            if (triggersDisabled) await emulatorRequest(`${hub}/functions/enableBackgroundTriggers`, 'PUT', 'Enable emulator triggers');
        } finally {
            await deleteApp(app);
        }
    }
});
