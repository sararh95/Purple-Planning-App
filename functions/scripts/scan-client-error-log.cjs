const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { insideMarker, outsideBody, outsideKey, positiveText } = require('./test-client-error-http.cjs');

function scan(captureFile, debugFile, previousDebug) {
    const capture = fs.readFileSync(captureFile, 'utf8');
    const debugBytes = fs.readFileSync(debugFile);
    // Firebase CLI may append to a previous invocation's debug file.
    const start = debugBytes.subarray(0, previousDebug.length).equals(previousDebug) ? previousDebug.length : 0;
    assert.ok(debugBytes.length > start, 'A1 log scan captured debug output from this invocation');
    const debug = debugBytes.toString('utf8', start);
    const positive = capture.split(/\r?\n/).some(line =>
        line.includes('client_error_report') && line.includes(positiveText) && line.includes('web-client'));
    assert.equal(positive, true, 'A1 log scan found the accepted error report in emulator output');
    assert.equal(capture.includes(insideMarker), false, 'emulator output contains an in-envelope privacy canary');
    assert.equal(debug.includes(insideMarker), false, 'firebase-debug.log contains an in-envelope privacy canary');
    for (const [message, marker] of [
        ['Request body is missing data.', outsideBody],
        ['Request body has extra fields:', outsideKey],
    ]) {
        const seen = (capture + '\n' + debug).split(/\r?\n/).some(line => line.includes(message) && line.includes(marker));
        console.log(`A1 framework warning: ${message} ${seen ? 'observed' : 'absent'}`);
    }
    for (const line of capture.split(/\r?\n/)) {
        if (/^(ok \d+ - A1 |A1 HTTP PASS:)/.test(line)) console.log(line);
    }
    console.log('A1 log scan PASS: accepted report found; in-envelope canaries absent from both logs');
}

function run() {
    fs.mkdirSync('.client-error-logs', { recursive: true });
    const folder = fs.mkdtempSync(path.join('.client-error-logs', 'run-'));
    const capture = path.join(folder, 'emulator.log');
    const debugCopy = path.join(folder, 'firebase-debug.log');
    const debugFile = 'firebase-debug.log';
    const previousDebug = fs.existsSync(debugFile) ? fs.readFileSync(debugFile) : Buffer.alloc(0);
    const fd = fs.openSync(capture, 'wx');
    let result;
    try {
        const command = 'firebase emulators:exec --debug --only functions,firestore,auth,storage --project demo-purple-planning "node --test --test-reporter=tap functions/scripts/test-client-error-report.cjs && node functions/scripts/test-client-error-http.cjs"';
        result = spawnSync(command, {
            shell: true,
            stdio: ['ignore', fd, fd],
            env: {
                ...process.env,
                FUNCTIONS_DISCOVERY_TIMEOUT: '120',
                CLIENT_ERROR_REPORTS_ENABLED: 'true',
                A1_FIREBASE_DEBUG_COPY: debugCopy,
            },
        });
    } finally {
        fs.closeSync(fd);
    }
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `A1 emulator checks failed; see ${capture}`);
    scan(capture, fs.existsSync(debugFile) ? debugFile : debugCopy, previousDebug);
}

try {
    run();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
