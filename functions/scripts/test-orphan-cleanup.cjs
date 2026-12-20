'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const project = 'demo-purple-planning';
const bucketName = `${project}.appspot.com`;
const cli = path.join(__dirname, 'orphan-cleanup.cjs');
const publicLog = path.join(__dirname, 'public-log.cjs');
const emulatorKeys = ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST'];
const args = ['--project', project, '--bucket', bucketName];
const unexpected = 'Orphans stopped: an unexpected error (details withheld)';

const live = 'fixture-orphan-live-uid';
const rootless = 'fixture-orphan-rootless-uid';
const finance = 'fixture-orphan-finance-uid';
const uploads = 'fixture-orphan-upload-uid';
const uploadOnly = 'fixture-orphan-storage-only-uid';
const root = `users/${finance}`;
const debt = `${root}/debts/fixture-debt-id`;
const plan = `${debt}/bnpl_plans/fixture-plan-id`;
const deep = `users/${rootless}/debts/fixture-missing-debt/bnpl_plans/fixture-deep-plan`;
const amount = 54281.123456;
const upload = `user-uploads/${uploads}/fixture-private-file.txt`;

const seedDocs = [
    [`users/${live}`, { oldLink: [{ owner: finance }] }],
    [deep, { legacyAmount: { previous: [false, null, amount] } }],
    [root, { active: false }],
    [debt, { amount }],
    [plan, { userId: live, remaining: amount }],
    [`${root}/snapshots/fixture-snapshot-id`, { balance: amount }],
    [`users/${uploads}`, { upload }],
    ['fixtureOtherRoot/fixture-outside-users', { owner: rootless }],
];
const privateValues = [
    live, rootless, finance, uploads, uploadOnly, String(amount), upload, 'fixture-private-file.txt',
    'fixture-missing-debt', ...seedDocs.flatMap(([ref]) => [ref, ref.split('/').at(-1)]),
];

function loopback(key) {
    const host = process.env[key] ?? '';
    assert.match(host, /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/, `${key} must be loopback`);
    return `http://${host}`;
}

async function emulatorRequest(url, method, description) {
    const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(15000) });
    assert.equal(response.ok, true, `${description} returned HTTP ${response.status}`);
}

function withTemp(callback) {
    const directory = fs.mkdtempSync(path.join(__dirname, '.orphan-fixture-'));
    try {
        return callback(directory);
    } finally {
        for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file));
        fs.rmdirSync(directory);
    }
}

function withPreload(source, callback) {
    return withTemp(directory => {
        const preload = path.join(directory, 'preload.cjs');
        fs.writeFileSync(preload, source);
        return callback(preload);
    });
}

function run(argv = args, { wrapped = false, preload, env = {} } = {}) {
    const childEnv = { ...process.env };
    delete childEnv.GOOGLE_APPLICATION_CREDENTIALS;
    delete childEnv.NODE_DEBUG;
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete childEnv[key];
        else childEnv[key] = value;
    }
    const command = [...(preload ? ['--require', preload] : []), cli, ...argv];
    function invoke(parameters) {
        const child = spawnSync(process.execPath, parameters, {
            env: childEnv, encoding: 'utf8', timeout: 30000, windowsHide: true,
        });
        assert.ifError(child.error);
        assert.equal(child.signal, null);
        return child;
    }
    if (!wrapped) return invoke(command);
    return withTemp(directory => {
        childEnv.RUNNER_TEMP = directory;
        return invoke([publicLog, '--step', 'orphans', '--', process.execPath, ...command]);
    });
}

function assertStderr(result, allowSdkWarning) {
    if (!allowSdkWarning) {
        assert.equal(result.stderr, '');
        return;
    }
    const warning = /^\(node:[0-9]+\) MetadataLookupWarning: .*$/;
    const hint = '(Use `node --trace-warnings ...` to show where the warning was created)';
    const lines = result.stderr.replace(/\r\n/g, '\n').split('\n');
    if (lines.at(-1) === '') lines.pop();
    assert.ok(lines.every(line => warning.test(line) || line === hint), 'stderr contains only SDK warning lines');
    assert.ok(!lines.includes(hint) || lines.some(line => warning.test(line)), 'the hint accompanies an SDK warning');
}

function successLines(result, allowSdkWarning = true) {
    const missingCli = result.stderr.includes('MODULE_NOT_FOUND') && result.stderr.includes(cli);
    assert.equal(result.status, 0, missingCli ? 'CLI must exit 0 (CLI module missing)' : 'CLI must exit 0');
    assertStderr(result, allowSdkWarning);
    const lines = result.stdout.split('\n');
    assert.equal(lines.pop(), '', 'stdout ends in a newline');
    assert.equal(lines.length, 5, 'stdout contains exactly five lines');
    return lines;
}

function assertStop(result, reason, wrapped = false) {
    const stdout = `Orphans stopped: ${reason}\n${wrapped ? 'orphans: failed (exit 1)\n' : ''}`;
    assert.equal(result.stdout, stdout, 'CLI prints exactly the fixed stop output');
    assert.equal(result.status, 1);
    assertStderr(result, !wrapped);
}

function assertPrivate(result) {
    for (const value of privateValues) {
        assert.ok(!result.stdout.includes(value) && !result.stderr.includes(value), 'CLI disclosed fixture data');
    }
}

async function fingerprint(db, auth, bucket) {
    const { DocumentReference, Timestamp } = require('firebase-admin/firestore');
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
    const [objects] = await bucket.getFiles();
    const files = objects.map(file => [file.name, file.metadata]).sort(([a], [b]) => a.localeCompare(b));
    const stable = JSON.stringify({ documents, users, files }, (_key, value) => {
        if (value instanceof DocumentReference) {
            return { documentReference: [value.firestore.projectId, value.firestore.databaseId, value.path] };
        }
        if (value instanceof Timestamp) return { timestamp: [value.seconds, value.nanoseconds] };
        return value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
            : value;
    });
    return createHash('sha256').update(stable).digest('hex');
}

async function seed(db, auth, bucket) {
    const { Timestamp } = require('firebase-admin/firestore');
    await auth.createUser({ uid: live });
    const batch = db.batch();
    const legacyFields = {
        legacyOwnerRef: db.doc(`users/${live}`),
        legacyImportedAt: Timestamp.fromMillis(Date.UTC(2022, 0, 1)),
    };
    for (const [ref, data] of seedDocs) {
        batch.set(db.doc(ref), ref === deep ? { ...data, ...legacyFields } : data);
    }
    const writes = await batch.commit();
    await bucket.file(upload).save('fixture upload', { resumable: false });
    const stamps = writes.map(write => write.writeTime.toMillis());
    const hash = createHash('sha256').update(JSON.stringify({
        authAccounts: 1,
        folders: 4,
        keptUids: [live],
        leftovers: [
            [finance, 4, Math.max(...stamps.slice(2, 6))],
            [rootless, 1, stamps[1]],
            [uploads, 1, stamps[6]],
        ],
    })).digest('hex');
    return {
        lastSeedMillis: Math.max(...stamps),
        expected: [
            'Orphans: folders 4, with a sign-in account 1, leftovers 3, sign-in accounts 1',
            'Orphans: leftover documents 6, leftover finance documents 4, leftovers written in the last 30 days 3',
            'Orphans: links leftover->live 1, links live->leftover 1',
            'Orphans: leftover upload folders 1, upload files 1, upload soft-delete days 0',
            `Orphans: candidate hash ${hash}`,
        ],
    };
}

test('live bucket reads metadata, handles seconds, and stops on a metadata failure', async () => {
    const { readReport } = require('./orphan-cleanup.cjs');
    const input = {
        folderUids: [live], authUids: [live], authLookup: { [live]: 'found' },
        docs: [], bucketName, expectedBucket: bucketName,
    };
    let calls = 0;
    async function getFiles(options) {
        assert.deepEqual(options, { prefix: 'user-uploads/' });
        return [[]];
    }
    for (const [policy, days] of [
        [{ retentionDurationSeconds: '604800' }, 7],
        [{ retentionDurationSeconds: 172800 }, 2],
        [undefined, 0],
    ]) {
        const result = await readReport(input, {
            getFiles,
            async getMetadata() {
                calls++;
                return [{ softDeletePolicy: policy }];
            },
        }, false);
        assert.equal(result.ok, true);
        assert.match(result.lines[3], new RegExp(`upload soft-delete days ${days}$`));
    }
    const result = await readReport(input, {
        getFiles,
        async getMetadata() {
            calls++;
            throw new Error('fixture-private-storage-error');
        },
    }, false);
    assert.equal(calls, 4);
    assert.deepEqual(result, { ok: false, line: unexpected });
});

test('orphan dry run against isolated Firestore, Auth and Storage emulators', async t => {
    const [firestore, authServer, storage] = emulatorKeys.map(loopback);
    const hub = loopback('FIREBASE_EMULATOR_HUB');
    assert.equal(process.env.GCLOUD_PROJECT, project);
    assert.ok(project.startsWith('demo-'));
    process.env.STORAGE_EMULATOR_HOST = storage;

    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { getAuth } = require('firebase-admin/auth');
    const { getStorage } = require('firebase-admin/storage');
    const app = initializeApp({ projectId: project });
    const db = getFirestore(app);
    const auth = getAuth(app);
    const bucket = getStorage(app).bucket(bucketName);
    const clearAuth = () => emulatorRequest(`${authServer}/emulator/v1/projects/${project}/accounts`, 'DELETE', 'Clear Auth emulator');
    let triggersDisabled = false;
    try {
        await emulatorRequest(`${hub}/functions/disableBackgroundTriggers`, 'PUT', 'Disable emulator triggers');
        triggersDisabled = true;
        await emulatorRequest(`${firestore}/emulator/v1/projects/${project}/databases/(default)/documents`, 'DELETE', 'Clear Firestore emulator');
        await clearAuth();
        const [objects] = await bucket.getFiles();
        for (const file of objects) await file.delete();
        const { expected, lastSeedMillis } = await seed(db, auth, bucket);
        const seededFingerprint = await fingerprint(db, auth, bucket);

        await t.test('prints exact counts for three leftovers including a rootless deep legacy document', () => {
            assert.deepEqual(successLines(run()), expected);
        });

        await t.test('leaves every Firestore document, Auth user and Storage object unchanged', async () => {
            assert.equal(await fingerprint(db, auth, bucket), seededFingerprint, 'the first CLI run changed seeded emulator data');
            const result = run();
            assert.equal(await fingerprint(db, auth, bucket), seededFingerprint, 'the read-only CLI run changed seeded emulator data');
            assert.deepEqual(successLines(result), expected);
        });

        await t.test('counts links in both directions including a leftover plan with a live userId', () => {
            assert.equal(successLines(run())[2], 'Orphans: links leftover->live 1, links live->leftover 1');
        });

        await t.test('prints only the public lines directly and through the public log', () => {
            const direct = run();
            assertPrivate(direct);
            assert.deepEqual(successLines(direct), expected); // a Google SDK MetadataLookupWarning on stderr is noise (BL-O320)
            const wrapped = run(args, { wrapped: true });
            assertPrivate(wrapped);
            assert.deepEqual(successLines(wrapped, false), expected);
        });

        await t.test('counts an upload prefix with no user folder', async () => {
            await bucket.file(`user-uploads/${uploadOnly}/fixture-prefix-only.txt`).save('fixture upload', { resumable: false });
            assert.equal(successLines(run())[3], 'Orphans: leftover upload folders 2, upload files 2, upload soft-delete days 0');
        });

        await t.test('refuses a wrong bucket, including through the public log, without disclosing data', () => {
            const wrongBucket = [...args.slice(0, -1), `fixture-wrong-${finance}`];
            for (const wrapped of [false, true]) {
                const result = run(wrongBucket, { wrapped });
                assertPrivate(result);
                assertStop(result, 'the bucket name is wrong', wrapped);
            }
        });

        await t.test('hash and recent activity include a root write and a descendant write', async () => {
            const fixtureNow = lastSeedMillis + 1 + 30 * 86400000;
            const factsModule = require.resolve('../lib/orphanCleanup');
            const read = () => withPreload(`
                const assert = require('node:assert/strict');
                const facts = require(${JSON.stringify(factsModule)});
                const calculate = facts.orphanFacts;
                facts.orphanFacts = input => {
                    assert.ok(Number.isFinite(input.nowMillis) && Math.abs(input.nowMillis - Date.now()) <= 60000,
                        'the CLI must supply a current timestamp before using the fixture clock');
                    return calculate({ ...input, nowMillis: ${fixtureNow} });
                };
            `, preload => successLines(run(args, { preload })));
            const before = read();
            assert.match(before[1], /written in the last 30 days 0$/);
            assert.equal(read()[4], before[4], 'unchanged data has the same hash');

            await db.doc(`users/${uploads}`).update({ fixtureTouch: 1 });
            const afterRoot = read();
            assert.match(afterRoot[1], /written in the last 30 days 1$/, 'root-only write makes one leftover recent');
            assert.notEqual(afterRoot[4], before[4], 'root-only write changes the hash');

            await db.doc(deep).update({ fixtureTouch: 2 });
            const afterDescendant = read();
            assert.match(afterDescendant[1], /written in the last 30 days 2$/, 'descendant write makes a second leftover recent');
            assert.notEqual(afterDescendant[4], afterRoot[4], 'descendant write changes the hash');

            await db.doc('users/fixture-orphan-added-folder').set({});
            const afterFolder = read();
            assert.notEqual(afterFolder[4], afterDescendant[4], 'added folder changes the hash');
            await auth.createUser({ uid: 'fixture-orphan-auth-without-folder' });
            const afterAuth = read();
            assert.notEqual(afterAuth[4], afterFolder[4], 'added Auth user changes the hash');
            assert.equal(read()[4], afterAuth[4], 'unchanged data has the same hash after additions');
        });

        await t.test('requires a project and refuses mixed emulators and a non-demo project', () => {
            assertStop(run(args.slice(2)), '--project is required');
            for (const key of emulatorKeys) {
                assertStop(run(args, { env: { [key]: undefined } }), 'the Firestore, Auth and Storage emulator settings disagree');
            }
            assertStop(run(['--project', 'fixture-non-demo', '--bucket', bucketName]), 'the emulator needs a demo- project');
        });

        await t.test('refuses the wrong key project before loading an SDK', () => {
            withTemp(directory => {
                const key = path.join(directory, 'fixture-key.json');
                const preload = path.join(directory, 'refuse-sdk.cjs');
                fs.writeFileSync(key, JSON.stringify({ project_id: 'demo-fixture-other' }));
                fs.writeFileSync(preload, `
                    const Module = require('node:module');
                    const load = Module._load;
                    Module._load = function (name, ...args) {
                        if (name.startsWith('firebase-admin')) throw new Error('SDK loaded before key validation');
                        return load.call(this, name, ...args);
                    };
                `);
                const env = Object.fromEntries([...emulatorKeys, 'STORAGE_EMULATOR_HOST'].map(name => [name, undefined]));
                env.GOOGLE_APPLICATION_CREDENTIALS = key;
                assertStop(run(args, { preload, env }), 'the credentials are for another project');
            });
        });

        await t.test('stops when an Auth lookup throws without disclosing the error', () => {
            withPreload(`
                require('firebase-admin/auth').Auth.prototype.getUsers = async () => {
                    throw new Error(${JSON.stringify(finance)});
                };
            `, preload => {
                for (const wrapped of [false, true]) {
                    const result = run(args, { preload, wrapped });
                    assertPrivate(result);
                    assertStop(result, 'an Auth lookup failed', wrapped);
                }
            });
        });

        await t.test('stops when no folder has a sign-in account', async () => {
            await clearAuth();
            assertStop(run(), 'no folder has a sign-in account');
        });
    } finally {
        try {
            if (triggersDisabled) await emulatorRequest(`${hub}/functions/enableBackgroundTriggers`, 'PUT', 'Enable emulator triggers');
        } finally {
            await deleteApp(app);
        }
    }
});
