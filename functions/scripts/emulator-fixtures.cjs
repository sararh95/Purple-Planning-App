const { FieldValue } = require('firebase-admin/firestore');

// Test-only teardown for fixture users in the local Firestore emulator.
async function clearFixtureUser(db, uid) {
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
        !db.projectId.startsWith('demo-')) {
        throw Error('Fixture cleanup requires a local Firestore emulator and demo project');
    }
    // Receipts disappear with the fixture tree. Keep the same external reset
    // watermark as account clearing so queued deletes cannot demand a missing
    // baseline or recreate receipts after teardown. On failure, leave clearing
    // true; a partial fixture must not resume processing payments.
    const lifecycle = db.doc(`_accountLifecycle/${uid}`);
    await lifecycle.set({ clearing: true, clearedThrough: FieldValue.serverTimestamp() });
    await db.recursiveDelete(db.collection('users').doc(uid));
    await lifecycle.update({ clearing: false });
}

module.exports = { clearFixtureUser };
