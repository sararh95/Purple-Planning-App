const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { after, test } = require('node:test');
const admin = require('firebase-admin');
const logger = require('firebase-functions/logger');
const { requireDemo, validReport, invalidReports, insideMarker, positiveText } = require('./test-client-error-http.cjs');

requireDemo('FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST');
const project = process.env.GCLOUD_PROJECT;
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: project, storageBucket: `${project}.appspot.com` });
const exported = require('../lib/index');
const { reportClientError, clearMyData, deleteMyAccount } = exported;
const db = admin.firestore();
const globalCounter = db.doc('_clientErrorBudget/global');
const oneDay = 86_400_000;
const time = Date.UTC(2035, 5, 15, 23, 59, 59);
const utcDay = millis => new Date(millis).toISOString().slice(0, 10);
const privateId = uid => createHash('sha256').update(`pp-client-errors:${uid}`).digest('hex');
const userCounter = uid => db.doc(`_clientErrorLimits/${privateId(uid)}`);
let sequence = 0;

after(() => admin.app().delete());

function endpoint() {
    assert.equal(typeof reportClientError?.run, 'function', 'A1 exposes a callable for sanitized client errors');
    return reportClientError;
}

function request(uid, data = validReport, body = Buffer.from(JSON.stringify({ data }))) {
    return { auth: uid ? { uid } : undefined, data, rawRequest: { rawBody: body } };
}

async function reset(t, start = time) {
    endpoint();
    const uid = `a1-unit-fixture-${++sequence}`;
    const user = userCounter(uid);
    await globalCounter.delete();
    const { clientErrorClock } = require('../lib/clientErrors');
    const clock = t.mock.method(clientErrorClock, 'now', () => start);
    const log = t.mock.method(logger, 'write', () => {});
    const previousSwitch = process.env.CLIENT_ERROR_REPORTS_ENABLED;
    process.env.CLIENT_ERROR_REPORTS_ENABLED = 'true';
    t.after(async () => {
        if (previousSwitch === undefined) delete process.env.CLIENT_ERROR_REPORTS_ENABLED;
        else process.env.CLIENT_ERROR_REPORTS_ENABLED = previousSwitch;
        await user.delete();
        await globalCounter.delete();
    });
    return { uid, user, clock, log };
}

async function counters(user) {
    return Promise.all([user.get(), globalCounter.get()]).then(values => values.map(value => ({
        data: value.data(), updateTime: value.updateTime,
    })));
}

function logged(log) {
    return log.mock.calls.map(call => call.arguments[0]);
}

test('A1 registers reportClientError in us-west3 with a 10-second timeout and one instance', () => {
    const { __endpoint } = endpoint();
    assert.deepEqual(__endpoint.region, ['us-west3']);
    assert.equal(__endpoint.timeoutSeconds, 10);
    assert.equal(__endpoint.maxInstances, 1);
});

test('A1 rejects bad contract shapes and dev outside the emulator without reads, writes or logs', async t => {
    const { uid, user, log } = await reset(t);
    const before = await counters(user);
    const transactions = t.mock.method(db, 'runTransaction');
    const docs = t.mock.method(db, 'doc');
    const collections = t.mock.method(db, 'collection');
    const oldMode = process.env.FUNCTIONS_EMULATOR;
    delete process.env.FUNCTIONS_EMULATOR;
    try {
        for (const [label, data] of [...invalidReports(), ['dev version', { ...validReport, version: 'dev' }]]) {
            await assert.rejects(endpoint().run(request(uid, data)), { code: 'invalid-argument' }, label);
        }
        await assert.rejects(endpoint().run(request(uid, validReport, Buffer.alloc(2049))), { code: 'invalid-argument' });
        assert.equal(transactions.mock.callCount(), 0);
        assert.equal(docs.mock.callCount(), 0);
        assert.equal(collections.mock.callCount(), 0);
        assert.deepEqual(logged(log), []);
        assert.deepEqual(await counters(user), before);
    } finally {
        if (oldMode !== undefined) process.env.FUNCTIONS_EMULATOR = oldMode;
    }
});

test('A1 refuses a signed-out caller before body validation or any database access', async t => {
    const { user, log } = await reset(t);
    const before = await counters(user);
    const transactions = t.mock.method(db, 'runTransaction');
    const docs = t.mock.method(db, 'doc');
    const collections = t.mock.method(db, 'collection');
    await assert.rejects(endpoint().run(request(undefined, {}, Buffer.alloc(2049))), { code: 'unauthenticated' });
    assert.equal(transactions.mock.callCount(), 0);
    assert.equal(docs.mock.callCount(), 0);
    assert.equal(collections.mock.callCount(), 0);
    assert.deepEqual(logged(log), []);
    assert.deepEqual(await counters(user), before);
});

test('A1 logs each accepted report in the Error Reporting format using only contract fields', async t => {
    const { uid, log, user } = await reset(t);
    const frames = [...validReport.frames, { file: 'assets/App-0000aaaa.js', line: 12, col: 7 }];
    assert.deepEqual(await endpoint().run(request(uid, { ...validReport, frames })), { accepted: true });
    assert.deepEqual(await endpoint().run(request(uid, { ...validReport, frames: [] })), { accepted: true });
    const [withFrames, withoutFrames] = logged(log);
    assert.equal(log.mock.callCount(), 2);
    const base = {
        severity: 'ERROR',
        kind: 'client_error_report',
        '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent',
        serviceContext: { service: 'web-client', version: validReport.version },
        message: `Error: ${positiveText} (onerror)`,
    };
    assert.deepEqual(withFrames, {
        ...base,
        message: `${base.message}\n    at /assets/index-AbCd12_-.js:1:20\n    at /assets/App-0000aaaa.js:12:7`,
        context: { httpRequest: { url: '/budget' } },
    });
    assert.deepEqual(withoutFrames, {
        ...base,
        context: {
            httpRequest: { url: '/budget' },
            reportLocation: { filePath: 'web-client', lineNumber: 1, functionName: 'chunk_load_failed' },
        },
    });
    for (const logEntry of [withFrames, withoutFrames]) {
        const copy = { ...logEntry };
        delete copy['@type'];
        const serialized = JSON.stringify(copy);
        for (const privateValue of ['@', uid, privateId(uid), insideMarker, 'CANARYJANE', '98765.43']) {
            assert.equal(serialized.includes(privateValue), false, 'accepted log omits private values');
        }
    }
    const [userState, globalState] = await counters(user);
    assert.equal(userState.data.expireAt.toMillis(), time + 2 * oneDay);
    assert.deepEqual(globalState.data, { day: utcDay(time), count: 2 });
});

test('A1 enforces 30 per user, writes nothing on refusal and remembers the cap only until UTC day change', async t => {
    const { uid, user, clock, log } = await reset(t);
    await user.set({ day: utcDay(time), count: 30, expireAt: new Date(time + 2 * oneDay) });
    const before = await counters(user);
    const transactions = t.mock.method(db, 'runTransaction');
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: false });
    assert.equal(transactions.mock.callCount(), 1);
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: false });
    assert.equal(transactions.mock.callCount(), 1);
    assert.deepEqual(await counters(user), before);
    assert.deepEqual(logged(log), []);
    clock.mock.mockImplementation(() => time + 1000);
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: true });
    const [userState, globalState] = await counters(user);
    assert.equal(userState.data.day, utcDay(time + 1000));
    assert.equal(userState.data.count, 1);
    assert.deepEqual(globalState.data, { day: utcDay(time + 1000), count: 1 });
});

test('A1 writes one cap line at 200, refuses further callers without a transaction, and resets at midnight', async t => {
    const { uid, user, clock, log } = await reset(t);
    await globalCounter.set({ day: utcDay(time), count: 199 });
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: true });
    assert.deepEqual((await globalCounter.get()).data(), { day: utcDay(time), count: 200 });
    const before = await counters(user);
    const transactions = t.mock.method(db, 'runTransaction');
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: false });
    assert.equal(transactions.mock.callCount(), 0);
    assert.deepEqual(await counters(user), before);
    assert.deepEqual(logged(log).map(entry => entry.kind), ['client_error_report', 'client_error_cap']);
    clock.mock.mockImplementation(() => time + 1_000);
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: true });
    const [userState, globalState] = await counters(user);
    assert.equal(userState.data.count, 1);
    assert.deepEqual(globalState.data, { day: utcDay(time + 1_000), count: 1 });
});

test('A1 keeps pre-seeded global count at 200 with no write and no duplicate cap line', async t => {
    const { uid, user, log } = await reset(t);
    await globalCounter.set({ day: utcDay(time), count: 200 });
    const before = await counters(user);
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: false });
    assert.deepEqual(await counters(user), before);
    assert.deepEqual(logged(log), []);
});

test('A1 accepts exactly one of two parallel callers at global count 199 using one transaction per call', async t => {
    const parallelTime = time + 2 * oneDay;
    const { uid, user, log } = await reset(t, parallelTime);
    const second = `${uid}-second`;
    const otherCounter = userCounter(second);
    t.after(() => otherCounter.delete());
    await globalCounter.set({ day: utcDay(parallelTime), count: 199 });
    const transactions = t.mock.method(db, 'runTransaction');
    const results = await Promise.all([endpoint().run(request(uid)), endpoint().run(request(second))]);
    assert.equal(results.filter(result => result.accepted).length, 1);
    assert.equal(transactions.mock.callCount(), 2);
    assert.equal((await globalCounter.get()).get('count'), 200);
    assert.equal((await user.get()).exists, results[0].accepted);
    assert.equal((await otherCounter.get()).exists, results[1].accepted);
    assert.equal(logged(log).filter(entry => entry.kind === 'client_error_cap').length, 1);
});

test('A1 keeps using the same per-user counter after Clear data and Delete account', async t => {
    const { uid, user } = await reset(t, time + 3 * oneDay);
    await admin.auth().createUser({ uid });
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: true });
    await clearMyData.run(request(uid));
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: true });
    assert.equal((await user.get()).get('count'), 2);
    await deleteMyAccount.run(request(uid));
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: true });
    assert.equal((await user.get()).get('count'), 3);
});

test('A1 is silent when the server switch is false or missing', async t => {
    const { uid, user, log } = await reset(t);
    const before = await counters(user);
    const transactions = t.mock.method(db, 'runTransaction');
    const docs = t.mock.method(db, 'doc');
    const collections = t.mock.method(db, 'collection');
    process.env.CLIENT_ERROR_REPORTS_ENABLED = 'false';
    assert.deepEqual(await endpoint().run(request(uid, {})), { accepted: false });
    delete process.env.CLIENT_ERROR_REPORTS_ENABLED;
    assert.deepEqual(await endpoint().run(request(uid)), { accepted: false });
    assert.equal(transactions.mock.callCount(), 0);
    assert.equal(docs.mock.callCount(), 0);
    assert.equal(collections.mock.callCount(), 0);
    assert.deepEqual(await counters(user), before);
    assert.deepEqual(logged(log), []);
});

test('A1 reports unexpected transaction failure in fixed words without logging the error', async t => {
    const { uid, log } = await reset(t, time + 4 * oneDay);
    t.mock.method(db, 'runTransaction', async () => { throw new Error(`${insideMarker}_INTERNAL`); });
    await assert.rejects(endpoint().run(request(uid)), { code: 'internal', message: 'Could not record the client error.' });
    assert.deepEqual(logged(log), [{
        severity: 'ERROR', kind: 'client_error_internal', message: 'Client error reporting failed.',
    }]);
});
