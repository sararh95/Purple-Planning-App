'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const guard = path.join(__dirname, 'public-log.cjs');
const node = process.execPath;
const totals = 'Totals: 20 user(s), 0 skipped, 170 transactions, 170 already had receipts, 0 to create, 0 created, 0 mismatches, 0 after cutover without receipts';
const baselineRefusals = [
    'Baseline stopped: transactions were written inside the quiet window',
    'Baseline stopped: data changed during apply',
    'Baseline stopped: payment receipts are incomplete',
    'Baseline stopped: transactions after the cutover have no receipt; stop and tell the owner',
    'Baseline stopped: an unexpected error (details withheld)',
];
const shapes = 'Shapes: R3c-plan: accounts 1, leftovers 2';
const orphans = 'Orphans: folders 5, with a sign-in account 4, leftovers 3, sign-in accounts 2';
const privateLine = 'Fixture user users/fake-uid/transactions/fake-id; Fixture Coffee Shop 12.34';
const warning = '(node:123) MetadataLookupWarning: fixture network error';
const warningHint = '(Use `node --trace-warnings ...` to show where the warning was created)';
const exportLines = [
    'name: projects/demo-fixture/databases/(default)/operations/fixture-op',
    'outputUriPrefix: gs://fixture-backup/fixture-private-export',
];
const lines = (...values) => `${values.join('\n')}\n`;
const withheld = (step, count) => lines(`${step}: withheld ${count} line(s)`, `${step}: failed (withheld output)`);

function runCase({ step, out = '', err = '', code = 0, stdout, status, setup }) {
    const temp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'public-log-fixture-'));
    try {
        const env = { ...process.env, RUNNER_TEMP: temp };
        delete env.NODE_DEBUG;
        const marker = path.join(temp, 'called');
        const child = [node, '-e', setup
            ? `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'called');`
            : `process.stdout.write(${JSON.stringify(out)});process.stderr.write(${JSON.stringify(err)});process.exitCode=${code};`];
        const args = setup ? setup(env, child, temp) : ['--step', step, '--', ...child];
        const result = spawnSync(node, [guard, ...args], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
        assert.ifError(result.error);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, '', 'the public logger never writes to stderr');
        assert.equal(result.status, status);
        if (setup) assert.equal(fs.existsSync(marker), false, 'invalid invocation ran its child');
    } finally {
        for (const file of fs.readdirSync(temp)) fs.unlinkSync(path.join(temp, file));
        fs.rmdirSync(temp);
    }
}

test('public log accepts the baseline Totals line and ignores SDK warning noise', () => {
    runCase({ step: 'baseline', out: lines(totals), err: lines(warning, warningHint), stdout: lines(totals), status: 0 });
});

for (const refusal of baselineRefusals) {
    test(`public log preserves the baseline refusal: ${refusal}`, () => {
        runCase({ step: 'baseline', err: lines(refusal), code: 1, stdout: lines(refusal, 'baseline: failed (exit 1)'), status: 1 });
    });
}

test('public log withholds private baseline stdout and stderr and rejects malformed counts', () => {
    runCase({ step: 'baseline', out: lines(totals, totals.replace('20 user', '2O user'), privateLine), err: lines(privateLine),
        stdout: lines(totals) + withheld('baseline', 3), status: 1 });
});

test('public log preserves a failing child status and withholds its private error', () => {
    runCase({ step: 'baseline', err: lines(warning, warningHint, privateLine), code: 7,
        stdout: lines('baseline: failed (exit 7)'), status: 7 });
});

test('public log preserves a shapes count and rejects an unknown row and stderr detail', () => {
    runCase({ step: 'shapes', out: `${shapes}\r\n`, stdout: lines(shapes), status: 0 });
    runCase({ step: 'shapes', out: lines(shapes, 'Shapes: F9: accounts 3, leftovers 4'), err: lines(privateLine),
        stdout: lines(shapes) + withheld('shapes', 2), status: 1 });
});

test('public log preserves an orphan count and fixed refusal, and rejects private output', () => {
    runCase({ step: 'orphans', out: orphans, stdout: lines(orphans), status: 0 });
    const refusal = 'Orphans stopped: an Auth lookup failed';
    runCase({ step: 'orphans', err: lines(refusal, privateLine), code: 3, stdout: lines(refusal, 'orphans: failed (exit 3)'), status: 3 });
    runCase({ step: 'orphans', out: lines(privateLine), stdout: withheld('orphans', 1), status: 1 });
});

test('public log reports export status without printing the operation or backup URI', () => {
    runCase({ step: 'export', out: lines(...exportLines), err: lines(privateLine), stdout: lines('Export: done'), status: 0 });
    runCase({ step: 'export', out: lines(...exportLines), err: lines(privateLine), code: 3,
        stdout: lines('export: failed (exit 3)'), status: 3 });
});

const usage = 'public-log: usage: --step <name> -- <command...>';
const noTemp = 'public-log: RUNNER_TEMP is not set';
const baseline = (_env, child) => ['--step', 'baseline', '--', ...child];
const invalid = [
    ['missing --step', usage, (_env, child) => ['--', ...child]],
    ['missing separator', usage, (_env, child) => ['--step', 'baseline', ...child]],
    ['missing command', usage, () => ['--step', 'baseline', '--']],
    ['unknown step', 'public-log: unknown step', (_env, child) => ['--step', 'invalid-step', '--', ...child]],
    ['missing RUNNER_TEMP', noTemp, (env, child) => {
        delete env.RUNNER_TEMP;
        return baseline(env, child);
    }],
    ['RUNNER_TEMP is a file', noTemp, (env, child, temp) => {
        env.RUNNER_TEMP = path.join(temp, 'file');
        fs.writeFileSync(env.RUNNER_TEMP, 'fixture');
        return baseline(env, child);
    }],
    ['NODE_DEBUG is set', 'public-log: NODE_DEBUG is set', (env, child) => {
        env.NODE_DEBUG = 'fixture';
        return baseline(env, child);
    }],
];

for (const [name, message, setup] of invalid) {
    test(`public log refuses ${name} without running the child`, () => {
        runCase({ setup, stdout: lines(message), status: 2 });
    });
}
