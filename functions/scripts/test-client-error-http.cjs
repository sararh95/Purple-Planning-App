const assert = require('node:assert/strict');
const { copyFileSync } = require('node:fs');

const project = 'demo-purple-planning';
const positiveText = 'A page\'s code file failed to load.';
const insideMarker = 'A1PRIVATECANARY';
const outsideBody = 'A1_OUTSIDE_ENVELOPE';
const outsideKey = 'A1_EXTRA_ENVELOPE_KEY';
const loopback = /^(localhost|127\.0\.0\.1):\d+$/;
const validReport = {
    source: 'onerror', code: 'chunk_load_failed', name: 'Error', version: 'a'.repeat(40),
    route: '/budget', frames: [{ file: 'assets/index-AbCd12_-.js', line: 1, col: 20 }],
};

function requireDemo(...hosts) {
    assert.equal(process.env.GCLOUD_PROJECT, project, 'A1 tests require the demo project');
    for (const host of hosts) {
        assert.match(process.env[host] || '', loopback, `A1 tests require local ${host}`);
    }
}

function invalidReports() {
    const { source, ...withoutSource } = validReport;
    const frame = (file, line = 1, col = 1) => ({ ...validReport, frames: [{ file, line, col }] });
    const file = validReport.frames[0].file;
    return [
        ['extra key', { ...validReport, extra: `${insideMarker}_EXTRA` }],
        ['missing key', { ...withoutSource, frames: [{ file: `assets/${insideMarker}-abcdefgh.js`, line: 1, col: 1 }] }],
        ['message key', { ...validReport, message: `${insideMarker}_MESSAGE` }],
        ['name Alice', { ...validReport, name: 'Alice' }],
        ['unknown code', { ...validReport, code: `${insideMarker}_CODE` }],
        ['unknown source', { ...validReport, source: `${insideMarker}_SOURCE` }],
        ['unknown name', { ...validReport, name: `${insideMarker}_NAME` }],
        ['frame with no Vite hash', frame('Alice.js')],
        ['frame with a short file name', frame('assets/x.js')],
        ['frame with a host', frame(`https://${insideMarker}.example.test/${file}`)],
        ['frame with a folder', frame(`assets/${insideMarker}/x-abcdefgh.js`)],
        ['frame with an extra key', { ...validReport, frames: [{ ...validReport.frames[0], message: insideMarker }] }],
        ['nine frames', { ...validReport, frames: Array(9).fill(validReport.frames[0]) }],
        ['zero line', frame(file, 0)],
        ['over-limit column', frame(file, 1, 10_000_001)],
        ['non-integer line', frame(file, 1.5)],
        ['string column', frame(file, 1, `${insideMarker}_COL`)],
        ['string line', frame(file, `${insideMarker}_LINE`)],
        ['eight-character version', { ...validReport, version: '12345678' }],
        ['seven-character version', { ...validReport, version: '1234567' }],
        ['uppercase version', { ...validReport, version: 'a'.repeat(39) + 'F' }],
        ['version with trailing newline', { ...validReport, version: 'a'.repeat(40) + '\n' }],
        ['unknown version', { ...validReport, version: `${insideMarker}_VERSION` }],
        ...['/goals/jane', '/budget?x=1', '/budget#x', '%2Fbudget', 'budget', '../budget', '/BUDGET', `/${insideMarker}_ROUTE`]
            .map(route => [`route ${route.startsWith('/A1') ? 'with canary' : route}`, { ...validReport, route }]),
    ];
}

async function testHttp() {
    requireDemo('FIREBASE_EMULATOR_HUB', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST');
    const hub = await fetch(`http://${process.env.FIREBASE_EMULATOR_HUB}/emulators`, { redirect: 'error' });
    assert.equal(hub.ok, true, 'local emulator hub is available');
    const { functions } = await hub.json();
    const functionHost = `${functions?.host}:${functions?.port}`;
    assert.match(functionHost, loopback, 'A1 needs a loopback Functions emulator');

    const authBase = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;
    const fixtureEmail = 'a1-http@example.test';
    const fixturePassword = 'a1-synthetic-fixture';
    const postJson = (url, data) => fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
    });
    const createAccount = await fetch(`${authBase}/projects/${project}/accounts`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
        body: JSON.stringify({ email: fixtureEmail, password: fixturePassword, emailVerified: true }),
    });
    assert.equal(createAccount.ok, true, 'the Auth emulator creates the verified fixture');
    const auth = await postJson(`${authBase}/accounts:signInWithPassword?key=fake-emulator-key`, {
        email: fixtureEmail, password: fixturePassword, returnSecureToken: true,
    });
    assert.equal(auth.ok, true, 'the Auth emulator issues a fixture ID token');
    const { idToken } = await auth.json();
    assert.equal(typeof idToken, 'string');
    // App Check's emulator-only debug behavior accepts mock tokens.
    const jwtPart = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const mockAppCheck = `${jwtPart({ alg: 'none', typ: 'JWT' })}.${jwtPart({ sub: 'a1-test-app' })}.mock`;
    const endpoint = `http://${functionHost}/${project}/us-west3/reportClientError`;
    const signedIn = { authorization: `Bearer ${idToken}`, 'X-Firebase-AppCheck': mockAppCheck };
    const signedOut = { 'X-Firebase-AppCheck': mockAppCheck };

    async function call(body, headers = signedIn, contentType = 'application/json') {
        const response = await fetch(endpoint, {
            method: 'POST', redirect: 'error', headers: { ...headers, 'content-type': contentType },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        });
        const text = await response.text();
        let json;
        try { json = JSON.parse(text); } catch { /* the HTTP parser can return a plain response */ }
        return { status: response.status, json };
    }

    async function refuse(label, body, expected, headers, contentType) {
        const result = await call(body, headers, contentType);
        assert.equal(result.status, expected, label);
    }

    await refuse('App Check is required', { data: validReport }, 401, { authorization: signedIn.authorization });
    await refuse('sign-in is required', { data: validReport }, 401, signedOut);
    await refuse('malformed JSON', `{"data":"${insideMarker}_MALFORMED"`, 400);
    await refuse('oversized data', { data: { ...validReport, name: insideMarker.repeat(8_000) } }, 400);
    await refuse('wrong content type', { data: { ...validReport, name: `${insideMarker}_TYPE` } }, 400, signedIn, 'text/plain');
    for (const [label, data] of invalidReports()) {
        await refuse(label, { data }, 400);
        await refuse(`${label} signed out`, { data }, 401, signedOut);
    }
    // These markers identify the documented pre-handler warnings. Only the
    // marker in the data envelope must stay absent from both captured logs.
    await refuse('no callable envelope', { marker: outsideBody }, 400);
    await refuse('extra envelope key', { data: { ...validReport, name: `${insideMarker}_ENVELOPE` }, [outsideKey]: true }, 400);

    const contract = require('../lib/clientErrorContract');
    const dimensions = [
        contract.CLIENT_ERROR_SOURCES,
        contract.CLIENT_ERROR_CODES,
        contract.CLIENT_ERROR_NAMES,
        contract.CLIENT_ERROR_ROUTES,
    ];
    const count = Math.max(...dimensions.map(values => values.length));
    for (let i = 0; i < count; i++) {
        const [source, code, name, route] = dimensions.map(values => values[i % values.length]);
        const frame = { file: 'assets/A_0-AbCd12_-.js', line: 1, col: 10_000_000 };
        const data = {
            source, code, name, route,
            version: ['0'.repeat(40), 'f'.repeat(40), 'dev'][i % 3],
            frames: i % 3 === 0 ? [] : Array.from({ length: i % 3 === 1 ? 1 : 8 },
                (_, j) => (i + j) % 2 === 0 ? frame : { ...frame, line: 10_000_000, col: 1 }),
        };
        const result = await call({ data });
        assert.equal(result.status, 200, `contract fixture ${i} passes App Check and the HTTP decoder`);
        assert.equal(result.json?.result?.accepted, true, `contract fixture ${i} is accepted`);
        await refuse(`contract fixture ${i} requires sign-in`, { data }, 401, signedOut);
    }
    const control = await call({ data: validReport });
    assert.deepEqual(control, { status: 200, json: { result: { accepted: true } } }, 'accepted log positive control');
    // The CLI can remove its original debug file as part of emulator shutdown.
    if (process.env.A1_FIREBASE_DEBUG_COPY) copyFileSync('firebase-debug.log', process.env.A1_FIREBASE_DEBUG_COPY);
    console.log(`A1 HTTP PASS: framework and App Check checks, rejected fixtures, and ${count + 1} accepted contract fixtures`);
}

module.exports = { requireDemo, validReport, invalidReports, insideMarker, outsideBody, outsideKey, positiveText };

if (require.main === module) {
    testHttp().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
