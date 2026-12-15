import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage';

const ownerUid = 'storage-owner';
const ownerPath = `user-uploads/${ownerUid}`;
const protectedPath = `${ownerPath}/existing.pdf`;
const outsidePath = `exports/${ownerUid}/existing.pdf`;
const pdf = { contentType: 'application/pdf' };
const bytes = Uint8Array.of(37, 80, 68, 70);
const denied = { code: 'storage/unauthorized' };
const sizeLimit = 10 * 1024 * 1024;

let testEnv;
let owner;

before(async () => {
    testEnv = await initializeTestEnvironment({
        projectId: 'demo-purple-planning',
        storage: { rules: readFileSync(new URL('../storage.rules', import.meta.url), 'utf8') },
    });
    owner = testEnv.authenticatedContext(ownerUid).storage();
    await testEnv.withSecurityRulesDisabled(async context => {
        const storage = context.storage();
        // Seed existing objects so the read checks exercise access to real data.
        await uploadBytes(ref(storage, protectedPath), bytes, pdf);
        await uploadBytes(ref(storage, outsidePath), bytes, pdf);
    });
});

after(async () => {
    await testEnv?.cleanup();
});

for (const [extension, contentType] of [['pdf', 'application/pdf'], ['png', 'image/png']]) {
    test(`Storage lets the owner upload and read a ${extension.toUpperCase()}`, async () => {
        const file = ref(owner, `${ownerPath}/allowed.${extension}`);
        await uploadBytes(file, bytes, { contentType });
        assert.deepEqual(new Uint8Array(await getBytes(file)), bytes);
    });
}

for (const [size, description] of [[sizeLimit, 'exactly 10 MiB'], [sizeLimit + 1, 'over 10 MiB']]) {
    test(`Storage refuses an owner upload of ${description}`, async () => {
        const file = ref(owner, `${ownerPath}/oversized-${size}.pdf`);
        await assert.rejects(uploadBytes(file, new Uint8Array(size), pdf), denied);
    });
}

for (const contentType of ['text/plain', 'text/html']) {
    test(`Storage refuses an owner upload with type ${contentType}`, async () => {
        const file = ref(owner, `${ownerPath}/unsupported.pdf`);
        await assert.rejects(uploadBytes(file, bytes, { contentType }), denied);
    });
}

test('Storage denies another signed-in user read and write access to the owner path', async () => {
    const stranger = testEnv.authenticatedContext('storage-stranger').storage();
    const file = ref(stranger, protectedPath);
    await assert.rejects(getBytes(file), denied);
    await assert.rejects(uploadBytes(file, bytes, pdf), denied);
});

test('Storage denies a signed-out user read and write access to the owner path', async () => {
    const signedOut = testEnv.unauthenticatedContext().storage();
    const file = ref(signedOut, protectedPath);
    await assert.rejects(getBytes(file), denied);
    await assert.rejects(uploadBytes(file, bytes, pdf), denied);
});

test('Storage denies the owner read and write access outside user-uploads', async () => {
    const file = ref(owner, outsidePath);
    await assert.rejects(getBytes(file), denied);
    await assert.rejects(uploadBytes(file, bytes, pdf), denied);
});

test('Storage refuses a client delete of the owner file', async () => {
    await assert.rejects(deleteObject(ref(owner, protectedPath)), denied);
});
