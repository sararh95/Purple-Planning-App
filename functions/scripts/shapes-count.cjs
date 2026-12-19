#!/usr/bin/env node
'use strict';

const { readFileSync } = require('node:fs');

const collections = [
    'transactions', 'accounts', 'debts', 'budgets', 'bnpl_plans', '_paymentState', 'monthlyClosures', 'maintenance',
];

function stop(reason) {
    process.stdout.write(`Shapes count stopped: ${reason}\n`);
    process.exitCode = 1;
}

async function readInput(db, auth) {
    const folderUids = (await db.collection('users').listDocuments()).map(ref => ref.id);
    const docs = [];
    for (const collection of collections) {
        const snapshot = await db.collectionGroup(collection).get();
        for (const doc of snapshot.docs) {
            if (doc.ref.path.startsWith('users/')) {
                docs.push({ path: doc.ref.path, data: doc.data(), createMillis: doc.createTime.toMillis() });
            }
        }
    }

    const lifecycle = Object.create(null);
    for (const uid of folderUids) {
        const doc = await db.doc(`_accountLifecycle/${uid}`).get();
        if (doc.exists) lifecycle[uid] = doc.data();
    }

    const authUids = [];
    for (let offset = 0; offset < folderUids.length; offset += 100) {
        const batch = folderUids.slice(offset, offset + 100).map(uid => ({ uid }));
        const { users } = await auth.getUsers(batch);
        authUids.push(...users.map(user => user.uid));
    }
    return { folderUids, authUids, lifecycle, docs };
}

async function main(argv) {
    if (argv.some(arg => arg.startsWith('--database') && arg !== '--database')) return stop('the database name is not allowed');
    const databaseFlag = argv.indexOf('--database');
    let database;
    if (databaseFlag !== -1) {
        database = argv[databaseFlag + 1];
        if (argv.lastIndexOf('--database') !== databaseFlag || argv[databaseFlag - 1] === '--project'
            || database?.length !== 11 || !/^r0-[0-9]{8}$/.test(database)) {
            return stop('the database name is not allowed');
        }
        argv.splice(databaseFlag, 2);
    }
    const projectFlag = argv.indexOf('--project');
    const project = projectFlag < 0 ? undefined : argv[projectFlag + 1];
    if (!project || project.startsWith('-')) return stop('--project is required');
    if (argv.length !== 3 || !argv.includes('--all-users')) throw new Error('Invalid arguments');

    const firestoreEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
    const authEmulator = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
    if (firestoreEmulator !== authEmulator) return stop('the Firestore and Auth emulator settings disagree');
    if (firestoreEmulator) {
        if (!project.startsWith('demo-')) return stop('the emulator needs a demo- project');
    } else {
        const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
        const keyProject = keyFile && JSON.parse(readFileSync(keyFile, 'utf8')).project_id;
        if (keyProject !== project) return stop('the credentials are for another project');
    }

    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { getAuth } = require('firebase-admin/auth');
    const { countShapes, formatShapes } = require('../lib/shapesCount');
    const { countRepairCandidates, formatCandidates } = require('../lib/repairCandidates');
    const app = initializeApp({ projectId: project });
    let lines;
    try {
        const db = database ? getFirestore(app, database) : getFirestore(app);
        const input = await readInput(db, getAuth(app));
        const shapes = formatShapes(countShapes(input));
        const candidates = formatCandidates(countRepairCandidates(input));
        lines = [...shapes, ...candidates];
    } finally {
        await deleteApp(app);
    }
    process.stdout.write(`${lines.join('\n')}\n`);
}

main(process.argv.slice(2)).catch(() => stop('an unexpected error (details withheld)'));
