'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const project = 'demo-purple-planning';
const database = 'r0-20261217';

function loopback(name) {
    const host = process.env[name] ?? '';
    assert.match(host, /^(?:localhost|127\.0\.0\.1):[0-9]+$/, `${name} must be loopback`);
    return `http://${host}`;
}

async function request(url, method, description) {
    const response = await fetch(url, { method, redirect: 'error' });
    assert.equal(response.ok, true, description);
}

async function withEmulators(callback) {
    const firestore = loopback('FIRESTORE_EMULATOR_HOST');
    const authServer = loopback('FIREBASE_AUTH_EMULATOR_HOST');
    const hub = loopback('FIREBASE_EMULATOR_HUB');
    assert.equal(process.env.GCLOUD_PROJECT, project);

    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { getAuth } = require('firebase-admin/auth');
    const app = initializeApp({ projectId: project });
    const toggle = action => request(`${hub}/functions/${action}BackgroundTriggers`, 'PUT', `${action} background triggers`);
    const clear = id => request(`${firestore}/emulator/v1/projects/${project}/databases/${id}/documents`, 'DELETE', 'Clear one emulator database');
    try {
        const live = getFirestore(app);
        const copy = getFirestore(app, database);
        await toggle('disable');
        try {
            await callback({ live, copy, clear, auth: getAuth(app), clearAuth: () =>
                request(`${authServer}/emulator/v1/projects/${project}/accounts`, 'DELETE', 'Clear emulator Auth') });
        } finally {
            await toggle('enable');
        }
    } finally {
        await deleteApp(app);
    }
}

test('Firestore isolates named and default databases, including clearing either side', async () => {
    await withEmulators(async ({ live, copy, clear }) => {
        const livePath = 'rehearsalIsolation/defaultOnly';
        const copyPath = 'rehearsalIsolation/copyOnly';
        await live.doc(livePath).set({ side: 'live' });
        await copy.doc(copyPath).set({ side: 'copy' });
        assert.equal((await live.doc(copyPath).get()).exists, false);
        assert.equal((await copy.doc(livePath).get()).exists, false);

        await clear(database);
        assert.equal((await copy.doc(copyPath).get()).exists, false);
        assert.deepEqual((await live.doc(livePath).get()).data(), { side: 'live' });

        await copy.doc(copyPath).set({ side: 'copy' });
        await clear('(default)');
        assert.equal((await live.doc(livePath).get()).exists, false);
        assert.deepEqual((await copy.doc(copyPath).get()).data(), { side: 'copy' });
        await clear(database);
    });
});

const labels = [
    'F1', 'F2', 'F3', 'F4', 'S1', 'S1b', 'S1c', 'S2', 'S2b', 'S2c', 'S3', 'S4', 'S5', 'S5b', 'S6', 'S6b', 'S7',
    'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D-blocked', 'D-closed',
    'R1a', 'R1a2', 'R1b', 'R1b2', 'R2', 'R2b', 'R3a', 'R3e', 'R3b', 'R3c-debt', 'R3c-account', 'R3c-plan', 'R3d',
];
const baselineLabels = ['B-transactions', 'B-receipts', 'B-to-create', 'B-mismatches', 'B-after-cutover'];
const projectArgs = ['--project', project];
const allUsers = [...projectArgs, '--all-users'];
const copyArgs = ['--database', database];
const databasePrefixCases = [
    [`--database=${database}`], ['--report', `--database=${database}`, '--apply'],
    ['--databases'], ['--database-id'], [...copyArgs, `--database=${database}`],
];
const tools = [
    ['shapes-count', allUsers, 'Shapes count', 'stdout'],
    ['payment-baseline', allUsers, 'Baseline', 'stderr'],
    ['rehearsal-compare', projectArgs, 'Compare', 'stdout'],
];
const cutover = 'PAYMENT_BASELINE_EMULATOR_CUTOVER';
const stopped = 'Compare stopped: a tool failed (details withheld)\n';
const note = 'Compare: note: live data may have changed since the backup time';
const uid = 'fixture-rehearsal-uid';
const marker = 'fixture-rehearsal-private';
const txId = 'fixture-rehearsal-tx';
const row = { type: 'expense', date: '2026-01-02', amount: 92.37, category: 'Fixture rehearsal merchant', description: marker };
const privateValues = [project, database, uid, marker, txId, row.date, row.category, '92.37', 'users/'];
const lines = (...values) => `${values.join('\n')}\n`;

function shapes(counts = {}) {
    return lines(...labels.map(id => {
        const [accounts, leftovers] = counts[id] ?? [0, 0];
        return `Shapes: ${id}: accounts ${accounts}, leftovers ${leftovers}`;
    }));
}

function totals({ users = 1, skipped = 0, receipts = 1, missing = 0, created = 0, mismatches = 0, after = 0 } = {}) {
    return lines(`Totals: ${users} user(s), ${skipped} skipped, ${receipts + missing + after} transactions, `
        + `${receipts} already had receipts, ${missing} to create, ${created} created, ${mismatches} mismatches, ${after} after cutover without receipts`);
}

function report({ different = [], data = 'yes', withoutCreationTimes = data, money = 'yes' } = {}) {
    return lines(
        ...[...labels, ...baselineLabels].map(id => `Compare: ${id}: ${different.includes(id) ? 'differs' : 'same'}`),
        ...(different.length ? [note] : []),
        `PASS-data: ${data}`,
        `PASS-data-without-creation-time-labels: ${withoutCreationTimes}`,
        `PASS-money: ${money}`,
    );
}

function run(command, args, { env = {}, wrapped = false, cwd } = {}) {
    const childEnv = { ...process.env, [cutover]: '4102444800:0', ...env };
    delete childEnv.NODE_DEBUG;
    if (!env.GOOGLE_APPLICATION_CREDENTIALS) delete childEnv.GOOGLE_APPLICATION_CREDENTIALS;
    const cli = [path.join(__dirname, `${command}.cjs`), ...args];
    const invocation = wrapped ? [path.join(__dirname, 'public-log.cjs'), '--step', 'rehearsal', '--', process.execPath, ...cli] : cli;
    const result = spawnSync(process.execPath, invocation, { cwd, env: childEnv, encoding: 'utf8', timeout: 30000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
}

function assertCompare(result, stdout, status = 0) {
    assert.equal(result.stdout, stdout, 'compare prints the complete fixed report');
    assert.equal(result.stderr, '', 'compare stderr is empty');
    assert.equal(result.status, status);
    for (const value of privateValues) assert.ok(!`${result.stdout}${result.stderr}`.includes(value), 'fixture data stayed private');
}

function toolStderr(stderr) {
    return stderr.replace(/^\(node:\d+\) MetadataLookupWarning: [^\r\n]+\r?\n(?:\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\r?\n)?/gm, '');
}

function withFixture(callback) {
    const folder = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), 'rehearsal-fixture-'));
    try {
        return callback(folder);
    } finally {
        for (const name of fs.readdirSync(folder)) fs.unlinkSync(path.join(folder, name));
        fs.rmdirSync(folder);
    }
}

function preload(folder, source) {
    const filename = path.join(folder, 'preload.cjs');
    fs.writeFileSync(filename, source);
    return `--require "${filename.replaceAll('\\', '/')}"`;
}

test('database refusals happen before SDK imports, credentials or child launches', () => {
    withFixture(folder => {
        const credentials = path.join(folder, 'fixture-key.json');
        const trace = path.join(folder, 'trace');
        fs.writeFileSync(credentials, JSON.stringify({ project_id: 'demo-fixture-other' }));
        const env = {
            FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined,
            GOOGLE_APPLICATION_CREDENTIALS: credentials,
            NODE_OPTIONS: preload(folder, `
const fs = require('node:fs');
const Module = require('node:module');
const spawn = require('node:child_process');
const mark = value => fs.appendFileSync(${JSON.stringify(trace)}, value + '\\n');
const load = Module._load;
Module._load = function (name, ...args) {
    if (/^firebase-admin(?:\\/|$)/.test(name)) mark('SDK import');
    return load.call(this, name, ...args);
};
const read = fs.readFileSync;
fs.readFileSync = function (filename, ...args) {
    if (filename === process.env.GOOGLE_APPLICATION_CREDENTIALS) mark('credential read');
    return read.call(this, filename, ...args);
};
for (const name of ['spawnSync', 'spawn', 'execFileSync', 'execFile']) {
    spawn[name] = () => { mark('child launch'); throw Error('fixture blocked child'); };
}`),
        };
        const names = ['(default)', 'default', '', 'r0-2026121', 'r0-202612170', 'R0-20261217', 'r0-2026121a',
            ' r0-20261217', 'r0-20261217\n', 'r0-20261217/x', '../r0-20261217', 'r0-2026 1217', '--apply'];
        const invalid = [...names.map(name => ['--database', name]), ['--database'], [...copyArgs, ...copyArgs], ...databasePrefixCases];
        const failures = [];
        assert.equal(run('shapes-count', allUsers, { env }).stdout, 'Shapes count stopped: the credentials are for another project\n');
        assert.equal(fs.readFileSync(trace, 'utf8'), 'credential read\n');
        fs.unlinkSync(trace);
        for (const [cli, args, prefix, stream] of tools) {
            const expected = `${prefix} stopped: the database name is not allowed\n`;
            const cases = cli === 'payment-baseline'
                ? [...invalid, ['--report', '--database', '--apply'], ['--user', ...copyArgs], ['--quiet-minutes', ...copyArgs]]
                : invalid;
            for (const flags of cases) {
                const output = run(cli, [...args, ...flags], { env });
                const other = stream === 'stdout' ? 'stderr' : 'stdout';
                if (output[stream] !== expected || output[other] !== '' || output.status !== 1 || fs.existsSync(trace)) {
                    failures.push(`${cli} ${JSON.stringify(flags)}: ${JSON.stringify(output[stream])}`);
                }
                if (fs.existsSync(trace)) fs.unlinkSync(trace);
            }
        }
        for (const flags of [['--apply'], ['--quiet-minutes', '0', '--apply']]) {
            const result = run('payment-baseline', [...allUsers, ...copyArgs, ...flags], { env });
            if (result.stderr !== 'Baseline stopped: a copy is never written\n' || result.stdout || result.status !== 1 || fs.existsSync(trace)) {
                failures.push(`payment-baseline ${JSON.stringify(flags)} reached an unexpected path`);
            }
            if (fs.existsSync(trace)) fs.unlinkSync(trace);
        }
        assert.deepEqual(failures, []);
    });
});

async function fingerprint({ live, copy, auth }) {
    async function snapshot(db) {
        const docs = [];
        async function visit(collection) {
            for (const ref of await collection.listDocuments()) {
                const doc = await ref.get();
                if (doc.exists) docs.push([ref.path, doc.data(), doc.updateTime]);
                for (const subcollection of await ref.listCollections()) await visit(subcollection);
            }
        }
        for (const collection of await db.listCollections()) await visit(collection);
        return docs.sort(([a], [b]) => a.localeCompare(b));
    }
    const users = (await auth.listUsers()).users.map(user => user.toJSON());
    return createHash('sha256').update(JSON.stringify([await snapshot(live), await snapshot(copy), users])).digest('hex');
}

async function seed(db, options = {}) {
    const batch = db.batch();
    const root = db.doc(`users/${uid}`);
    batch.set(root, { marker });
    batch.set(root.collection('transactions').doc(txId), row);
    if (!options.missing) batch.set(root.collection('_paymentState').doc(`tx_${txId}`), { row: options.mismatch ? { ...row, amount: 1 } : row });
    if (options.budget) batch.set(root.collection('budgets').doc('fixture-bad-budget'), { marker });
    if (options.clearing) batch.set(db.doc(`_accountLifecycle/${uid}`), { clearing: true });
    await batch.commit();
}

async function reset({ live, copy, clear }, { liveOptions, copyOptions } = {}) {
    // The now-proven DELETE calls are scoped to one database at a time.
    await clear('(default)');
    await clear(database);
    await seed(live, liveOptions);
    await seed(copy, copyOptions);
}

function compare(options) {
    return run('rehearsal-compare', [...projectArgs, ...copyArgs], options);
}

test('named tools and rehearsal compare read the selected emulators without changing documents or Auth', async t => {
    await withEmulators(async context => {
        const { auth, clearAuth, live, copy } = context;
        await clearAuth();
        await auth.createUser({ uid, email: 'rehearsal@example.invalid' });
        await t.test('preserves the no-flag output for saved rows with receipts', async () => {
            await reset(context);
            assert.equal(run('shapes-count', allUsers).stdout, shapes({ F1: [1, 0], F2: [1, 0], D2: [1, 0] }));
            assert.equal(run('payment-baseline', allUsers).stdout, totals());
        });
        await t.test('selects only the requested database and reacts only to changes on that side', async () => {
            await reset(context);
            const oldShape = { F1: [1, 0], F2: [1, 0], D2: [1, 0] };
            assert.equal(run('shapes-count', allUsers).stdout, shapes(oldShape));
            assert.equal(run('payment-baseline', allUsers).stdout, totals());
            const extraUid = 'fixture-copy-only-folder';
            await copy.doc(`users/${extraUid}/transactions/fixture-extra`).set(row);
            const copyShape = { ...oldShape, F1: [1, 1], F3: [0, 1], S7: [0, 1], D2: [1, 1] };
            assert.equal(run('shapes-count', [...allUsers, ...copyArgs]).stdout, shapes(copyShape));
            assert.equal(run('payment-baseline', [...allUsers, ...copyArgs]).stdout, totals({ users: 2, missing: 1 }));
            assert.equal(run('shapes-count', allUsers).stdout, shapes(oldShape));
            assert.equal(run('payment-baseline', allUsers).stdout, totals());
            await live.doc(`users/${uid}/budgets/fixture-default-only-budget`).set({ marker });
            const before = await fingerprint(context);
            assert.equal(run('shapes-count', allUsers).stdout, shapes({ ...oldShape, S4: [1, 0] }));
            assert.equal(run('shapes-count', [...allUsers, ...copyArgs]).stdout, shapes(copyShape));
            assert.equal(run('payment-baseline', [...allUsers, ...copyArgs]).stdout, totals({ users: 2, missing: 1 }));
            assert.equal(await fingerprint(context), before);
        });

        await t.test('refuses apply on the copy before any receipt can be written', async () => {
            await reset(context, { liveOptions: { missing: true }, copyOptions: { missing: true } });
            const before = await fingerprint(context);
            for (const flags of [['--apply'], ['--apply', '--quiet-minutes', '0']]) {
                const output = run('payment-baseline', [...allUsers, ...copyArgs, ...flags]);
                assert.equal(output.stdout, '');
                assert.equal(toolStderr(output.stderr), 'Baseline stopped: a copy is never written\n');
                assert.equal(output.status, 1);
            }
            assert.equal(await fingerprint(context), before);
            for (const db of [live, copy]) assert.equal((await db.collectionGroup('_paymentState').get()).size, 0);
        });

        await t.test('refuses database-prefix collisions without changing either database', async () => {
            await reset(context, { liveOptions: { missing: true }, copyOptions: { missing: true } });
            const before = await fingerprint(context);
            const failures = [];
            withFixture(cwd => {
                for (const [cli, args, prefix, stream] of tools) {
                    const cases = cli === 'payment-baseline'
                        ? [...databasePrefixCases, ['--report', `--database=${database}`, '--apply', '--quiet-minutes', '0']]
                        : databasePrefixCases;
                    for (const flags of cases) {
                        const result = run(cli, [...args, ...flags], { cwd });
                        const other = stream === 'stdout' ? 'stderr' : 'stdout';
                        if (result[stream] !== `${prefix} stopped: the database name is not allowed\n` || result[other] !== '' || result.status !== 1) {
                            failures.push(`${cli} ${JSON.stringify(flags)} did not refuse the database token`);
                        }
                    }
                }
            });
            assert.equal(await fingerprint(context), before, 'rejecting a database prefix must leave both databases and Auth unchanged');
            assert.deepEqual(failures, []);
        });

        const compareCases = [
            ['equal receipts and shapes', {}, {}, {}],
            ['one shape label differs', { budget: true }, {}, { different: ['S4'], data: 'no' }],
            ['the copy needs a receipt', { missing: true }, {}, { different: ['S7', 'B-receipts', 'B-to-create'], data: 'no', money: 'no' }],
            ['the copy receipt row differs', { mismatch: true }, {}, { different: ['B-mismatches'], money: 'no' }],
            ['an unreceipted copy row is after cutover', { missing: true }, {}, { different: ['S7', 'B-receipts', 'B-after-cutover'], data: 'no', money: 'no' }, '1:0'],
            ['both sides skipped a clearing user', { clearing: true }, { clearing: true }, { money: 'no' }],
        ];
        for (const [name, copyOptions, liveOptions, expected, override] of compareCases) {
            await t.test(name, async () => {
                await reset(context, { copyOptions, liveOptions });
                assertCompare(compare({ env: override ? { [cutover]: override } : {} }), report(expected));
            });
        }

        await t.test('compares different transaction totals even with complete receipts on both sides', async () => {
            await reset(context);
            const root = copy.doc(`users/${uid}`);
            await root.collection('transactions').doc('fixture-extra-copy-tx').set(row);
            await root.collection('_paymentState').doc('tx_fixture-extra-copy-tx').set({ row });
            assertCompare(compare(), report({ different: ['D2', 'B-transactions', 'B-receipts'], data: 'no', money: 'no' }));
        });

        await t.test('runs exactly four read commands and changes no data when a receipt is eligible', async () => {
            await reset(context, { copyOptions: { missing: true } });
            const before = await fingerprint(context);
            withFixture(folder => {
                const trace = path.join(folder, 'argv');
                const env = { NODE_OPTIONS: preload(folder, `
const cli = require('node:path').basename(process.argv[1] || '');
if (['shapes-count.cjs', 'payment-baseline.cjs'].includes(cli)) {
    require('node:fs').appendFileSync(${JSON.stringify(trace)}, JSON.stringify([cli, ...process.argv.slice(2)]) + '\\n');
}`) };
                assertCompare(compare({ env }), report({ different: ['S7', 'B-receipts', 'B-to-create'], data: 'no', money: 'no' }));
                assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
                    ['shapes-count.cjs', ...allUsers, ...copyArgs], ['shapes-count.cjs', ...allUsers],
                    ['payment-baseline.cjs', ...allUsers, ...copyArgs], ['payment-baseline.cjs', ...allUsers],
                ]);
            });
            assert.equal(await fingerprint(context), before);
        });

        await t.test('compares equal databases through the public log', async proof => {
            await reset(context);
            withFixture(folder => {
                const result = compare({ wrapped: true, env: { RUNNER_TEMP: folder } });
                assertCompare(result, report());
                proof.diagnostic(result.stdout.trimEnd());
            });
        });

        await t.test('a tool read failure emits only the fixed failure, also through public-log', async () => {
            await reset(context);
            withFixture(folder => {
                const trace = path.join(folder, 'injected');
                const env = { RUNNER_TEMP: folder, NODE_OPTIONS: preload(folder, `
const cli = require('node:path').basename(process.argv[1] || '');
if (cli === 'shapes-count.cjs' && process.argv.includes('--database')) {
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (name, ...args) {
        const original = load.call(this, name, ...args);
        if (name !== 'firebase-admin/firestore') return original;
        return { ...original, getFirestore(...firestoreArgs) {
            const db = original.getFirestore(...firestoreArgs);
            db.collection = () => {
                require('node:fs').appendFileSync(${JSON.stringify(trace)}, 'injected\\n');
                process.stderr.write(${JSON.stringify(marker)});
                throw Error(${JSON.stringify(marker)});
            };
            return db;
        } };
    };
}`) };
                assertCompare(compare({ env }), stopped, 1);
                assertCompare(compare({ env, wrapped: true }), stopped + 'rehearsal: failed\n', 1);
                assert.equal(fs.readFileSync(trace, 'utf8'), 'injected\ninjected\n');
            });
        });
    });
});

function compareWithFixture({ shapesCopy = shapes(), shapesLive = shapes(), baselineCopy = totals(), baselineLive = totals() }, expected, status) {
    withFixture(folder => {
        const trace = path.join(folder, 'injected');
        const env = { NODE_OPTIONS: preload(folder, `
const cli = require('node:path').basename(process.argv[1] || '');
const copy = process.argv.includes('--database');
const fixtures = ${JSON.stringify({ 'shapes-count.cjs': [shapesLive, shapesCopy], 'payment-baseline.cjs': [baselineLive, baselineCopy] })};
if (Object.hasOwn(fixtures, cli)) {
    require('node:fs').appendFileSync(${JSON.stringify(trace)}, cli + '\\n');
    process.stdout.write(fixtures[cli][Number(copy)], () => process.exit(0));
}`) };
        assertCompare(compare({ env }), expected, status);
        assert.ok(fs.existsSync(trace), 'the real tool child ran the injected fixture');
    });
}

test('treats only the creation-time labels as optional in the secondary PASS-data result', () => {
    compareWithFixture({ shapesCopy: shapes({ R1a: [1, 0] }) }, report({ different: ['R1a'], data: 'no', withoutCreationTimes: 'yes' }), 0);
});

for (const [name, fixture] of Object.entries({
    'a missing shape label': { shapesCopy: shapes().replace(/^Shapes: F1:.*\n/, '') },
    'a duplicate shape label': { shapesLive: shapes() + lines('Shapes: F1: accounts 0, leftovers 0') },
    'a private shape line': { shapesCopy: shapes() + lines(marker) },
    'a missing Totals line': { baselineCopy: '' },
    'duplicate Totals lines': { baselineLive: totals() + totals() },
    'an incomplete Totals line': { baselineCopy: totals().replace(', 0 after cutover without receipts', '') },
    'a dry run that reports created receipts': { baselineCopy: totals({ created: 1 }) },
})) {
    test(`fails closed on ${name}`, () => compareWithFixture(fixture, stopped, 1));
}
