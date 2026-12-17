#!/usr/bin/env node
'use strict';

const { readFileSync } = require('node:fs');

const unexpected = { ok: false, line: 'Orphans stopped: an unexpected error (details withheld)' };

function stopped(reason) {
    return { ok: false, line: `Orphans stopped: ${reason}` };
}

async function collectDocs(ref, docs) {
    const doc = await ref.get();
    if (doc.exists) {
        docs.push({ path: ref.path, data: doc.data(), updateMillis: doc.updateTime.toMillis() });
    }
    for (const collection of await ref.listCollections()) {
        // Missing documents can still have subcollections.
        for (const child of await collection.listDocuments()) await collectDocs(child, docs);
    }
}

async function readFirestore(db) {
    const refs = await db.collection('users').listDocuments();
    const docs = [];
    for (const ref of refs) await collectDocs(ref, docs);
    return { folderUids: refs.map(ref => ref.id), docs };
}

async function readAuth(auth, folderUids) {
    const authLookup = Object.create(null);
    for (let offset = 0; offset < folderUids.length; offset += 100) {
        const batch = folderUids.slice(offset, offset + 100).map(uid => ({ uid }));
        try {
            const { users, notFound } = await auth.getUsers(batch);
            for (const user of users) authLookup[user.uid] = 'found';
            for (const { uid } of notFound) authLookup[uid] = 'not-found';
        } catch {
            // Missing lookup results make orphanFacts stop.
        }
    }
    const authUids = [];
    let pageToken;
    do {
        const page = await auth.listUsers(1000, pageToken);
        authUids.push(...page.users.map(user => user.uid));
        pageToken = page.pageToken;
    } while (pageToken);
    return { authLookup, authUids };
}

async function readReport(input, bucket, emulator) {
    try {
        const [files] = await bucket.getFiles({ prefix: 'user-uploads/' });
        let softDeleteSeconds = null;
        if (!emulator) {
            const [metadata] = await bucket.getMetadata();
            const seconds = metadata.softDeletePolicy?.retentionDurationSeconds;
            if (seconds != null) softDeleteSeconds = Number(seconds);
        }
        const { orphanFacts } = require('../lib/orphanCleanup');
        return orphanFacts({ ...input, uploadNames: files.map(file => file.name), softDeleteSeconds, nowMillis: Date.now() });
    } catch {
        return unexpected;
    }
}

async function main(argv) {
    const projectIndex = argv.indexOf('--project');
    const project = projectIndex < 0 ? undefined : argv[projectIndex + 1];
    if (!project || project.startsWith('-')) return stopped('--project is required');
    const bucketIndex = argv.indexOf('--bucket');
    const bucketName = bucketIndex < 0 ? undefined : argv[bucketIndex + 1];
    if (argv.length !== 4 || !bucketName || bucketName.startsWith('-')) return unexpected;

    const firestoreEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
    const authEmulator = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
    const storageEmulator = Boolean(process.env.FIREBASE_STORAGE_EMULATOR_HOST);
    if (firestoreEmulator !== authEmulator || firestoreEmulator !== storageEmulator) {
        return stopped('the Firestore, Auth and Storage emulator settings disagree');
    }
    const demo = project.startsWith('demo-');
    if (storageEmulator) {
        if (!demo) return stopped('the emulator needs a demo- project');
    } else {
        const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
        const keyProject = keyFile && JSON.parse(readFileSync(keyFile, 'utf8')).project_id;
        if (keyProject !== project) return stopped('the credentials are for another project');
    }

    const expectedBucket = demo ? `${project}.appspot.com` : 'purple-planning.firebasestorage.app';
    if ((!demo && project !== 'purple-planning') || bucketName !== expectedBucket) {
        return stopped('the bucket name is wrong');
    }

    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { getAuth } = require('firebase-admin/auth');
    const { getStorage } = require('firebase-admin/storage');
    const app = initializeApp({ projectId: project });
    try {
        const firestore = await readFirestore(getFirestore(app));
        const auth = await readAuth(getAuth(app), firestore.folderUids);
        const bucket = getStorage(app).bucket(bucketName);
        return await readReport({ ...firestore, ...auth, bucketName, expectedBucket }, bucket, storageEmulator);
    } finally {
        await deleteApp(app);
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(() => unexpected).then(result => {
        if (!result.ok) process.exitCode = 1;
        process.stdout.write(`${result.ok ? result.lines.join('\n') : result.line}\n`);
    });
}

module.exports = { readReport };
