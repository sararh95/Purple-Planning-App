const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { getFirestore } = require('firebase-admin/firestore');
const { beforeUserCreated } = require('../lib/index');
const { FUNCTIONS_REGION } = require('../lib/genai');

const refusal = { code: 'permission-denied', message: 'Sign-up is by invitation only.' };

function requireSignupGate() {
    assert.equal(typeof beforeUserCreated?.run, 'function', 'Functions must export a beforeUserCreated blocking function');
    return beforeUserCreated;
}

for (const [name, email, verified, exists, expected] of [
    ['unverified email even with an invite', 'invited@example.com', false, true, undefined],
    ['missing email', undefined, true, true, undefined],
    ['empty email', '', true, true, undefined],
    ['whitespace email', '   ', true, true, undefined],
    ['email containing a slash', 'invited/other@example.com', true, true, undefined],
    ['email without an invite', 'unlisted@example.com', true, false, undefined],
    ['verified invited email', 'invited@example.com', true, true, 'invited@example.com'],
    ['email with mixed case and spaces', '  Invited@Example.com  ', true, true, 'invited@example.com'],
]) {
    test(`sign-up decision checks ${name}`, () => {
        requireSignupGate();
        const { eligibleSignupEmail } = require('../lib/signupGate');
        assert.equal(eligibleSignupEmail(email, verified, exists), expected);
    });
}

test('sign-up export runs before user creation in FUNCTIONS_REGION', () => {
    const { __endpoint: endpoint } = requireSignupGate();
    assert.equal(endpoint.blockingTrigger.eventType, 'providers/cloud.auth/eventTypes/user.beforeCreate');
    assert.deepEqual(endpoint.region, [FUNCTIONS_REGION]);
});

test('sign-up handler rejects a failed invite lookup with the fixed error', async ({ mock }) => {
    const gate = requireSignupGate();
    const lookup = mock.method(getFirestore(), 'doc', () => ({
        get: async () => { throw new Error('Synthetic Firestore failure'); },
    }));
    await assert.rejects(gate.run({ data: { email: ' Invited@Example.com ', emailVerified: true } }), refusal);
    assert.deepEqual(lookup.mock.calls.map(call => call.arguments), [['_signupAllow/invited@example.com']]);
});

test('sign-up handler rejects a stalled invite lookup within three seconds', async ({ mock }) => {
    const gate = requireSignupGate();
    mock.timers.enable({ apis: ['setTimeout'] });
    mock.method(getFirestore(), 'doc', () => ({ get: () => new Promise(() => {}) }));
    const denied = assert.rejects(
        gate.run({ data: { email: 'invited@example.com', emailVerified: true } }),
        refusal,
    );
    mock.timers.tick(3_000);
    await denied;
});

test('Auth emulator returns the blocking refusal for an unlisted password sign-up', async (context) => {
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    assert.match(host ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(process.env.GCLOUD_PROJECT, 'demo-purple-planning');
    const response = await fetch(`http://${host}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-emulator-key`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email: `unlisted-${randomUUID()}@example.com`,
            password: 'signup-test-pw-123',
            returnSecureToken: true,
        }),
    });
    assert.equal(response.ok, false, 'Auth must refuse the unlisted password sign-up');
    const { error } = await response.json();
    assert.match(error?.message ?? '', /\bBLOCKING_FUNCTION_ERROR_RESPONSE\s*:/);
    assert.match(error.message, /"message"\s*:\s*"Sign-up is by invitation only\."/);
    assert.match(error.message, /"status"\s*:\s*"PERMISSION_DENIED"/);
    context.diagnostic('Auth emulator returned BLOCKING_FUNCTION_ERROR_RESPONSE with PERMISSION_DENIED');
});
