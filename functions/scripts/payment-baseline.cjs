#!/usr/bin/env node
/**
 * Payment receipt baseline (BL-O134) — see functions/src/paymentBaseline.ts.
 *
 *   node functions/scripts/payment-baseline.cjs --project <id> (--user <uid> ... | --all-users)
 *        [--apply] [--quiet-minutes 15] [--report baseline-report.json] [--require-complete] [--database r0-YYYYMMDD]
 *
 * DRY RUN unless --apply. Dry run reads only and prints what it would create.
 * --apply refuses to run when any transaction was written in the last
 * --quiet-minutes (the write freeze / old-trigger drain check), and fails if
 * any non-receipt document changed while it ran.
 * --require-complete (dry run) exits 1 unless every transaction already has a
 * receipt that matches it — the gate the deploy workflow runs before functions.
 *
 * Credentials: GOOGLE_APPLICATION_CREDENTIALS (service account) for production,
 * or FIRESTORE_EMULATOR_HOST with a demo- project for rehearsal.
 * Run `npm --prefix functions run build` first: this loads functions/lib.
 */
const fs = require('node:fs');
const VALUE_FLAGS = new Set(['--database', '--project', '--user', '--quiet-minutes', '--report']);

function refuse(reason) {
    console.error(`Baseline stopped: ${reason}`);
    process.exitCode = 1;
}

function parse(argv) {
    const args = { users: [], apply: false, allUsers: false, quietMinutes: 15, report: null, project: null, requireComplete: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--project') args.project = argv[++i];
        else if (a === '--user') args.users.push(argv[++i]);
        else if (a === '--all-users') args.allUsers = true;
        else if (a === '--apply') args.apply = true;
        else if (a === '--quiet-minutes') args.quietMinutes = Number(argv[++i]);
        else if (a === '--report') args.report = argv[++i];
        else if (a === '--require-complete') args.requireComplete = true;
        else throw new Error(`Unknown argument ${a}`);
    }
    if (!args.project) throw new Error('--project is required (no default, on purpose)');
    if (!args.allUsers && !args.users.length) throw new Error('Name the scope: --user <uid> or --all-users');
    if (args.allUsers && args.users.length) throw new Error('Use --user or --all-users, not both');
    if (args.apply && args.requireComplete) throw new Error('--require-complete is a dry-run check; drop --apply');
    if (!Number.isFinite(args.quietMinutes) || args.quietMinutes < 0) throw new Error('--quiet-minutes must be a number');
    return args;
}

async function main() {
    const argv = process.argv.slice(2);
    if (argv.some(arg => arg.startsWith('--database') && arg !== '--database')) return refuse('the database name is not allowed');
    const databaseFlag = argv.indexOf('--database');
    let database;
    if (databaseFlag !== -1) {
        database = argv[databaseFlag + 1];
        const collision = argv.some((flag, index) => VALUE_FLAGS.has(flag) && (!argv[index + 1] || argv[index + 1].startsWith('-')));
        if (argv.lastIndexOf('--database') !== databaseFlag || collision
            || database?.length !== 11 || !/^r0-[0-9]{8}$/.test(database)) {
            return refuse('the database name is not allowed');
        }
        if (argv.includes('--apply')) return refuse('a copy is never written');
        argv.splice(databaseFlag, 2);
    }
    const args = parse(argv);
    const admin = require('firebase-admin');
    const { planPaymentBaseline, applyPaymentBaseline } = require('../lib/paymentBaseline');
    const emulator = process.env.FIRESTORE_EMULATOR_HOST;
    if (emulator && !args.project.startsWith('demo-')) throw new Error('Emulator runs must use a demo- project');
    if (!emulator) {
        const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
        const keyProject = keyFile && JSON.parse(fs.readFileSync(keyFile, 'utf8')).project_id;
        if (keyProject !== args.project) throw new Error(`Credentials are for project ${keyProject}, not ${args.project}`);
    }
    const app = admin.initializeApp({ projectId: args.project });
    const db = database ? require('firebase-admin/firestore').getFirestore(app, database) : admin.firestore();

    const uids = args.allUsers ? (await db.collection('users').listDocuments()).map(d => d.id) : args.users;
    const reports = [];
    const refusals = new Set();
    const totals = { skipped: 0, transactions: 0, alreadyBaselined: 0, toCreate: 0, created: 0, mismatches: 0, afterCutoverWithoutReceipt: 0 };
    for (const uid of uids) {
        const lifecycle = (await db.doc(`_accountLifecycle/${uid}`).get()).data();
        if (lifecycle?.clearing) {
            totals.skipped++;
            continue;
        }
        const plan = await planPaymentBaseline(db, uid);
        let report = plan.report;
        totals.toCreate += report.toCreate;
        const quietSince = Date.now() - args.quietMinutes * 60000;
        const latest = report.latestTransactionWrite && Date.parse(report.latestTransactionWrite);
        if (args.apply && latest && latest > quietSince) {
            refusals.add('Baseline stopped: transactions were written inside the quiet window');
        } else if (args.apply) {
            report = await applyPaymentBaseline(db, uid, plan);
            if (report.fingerprintAfter !== report.fingerprintBefore || report.changedSincePlan.length
                || report.afterCutoverWithoutReceipt !== plan.report.afterCutoverWithoutReceipt) {
                refusals.add('Baseline stopped: data changed during apply');
            }
        }
        reports.push(report);
        totals.transactions += report.transactions;
        totals.alreadyBaselined += report.alreadyBaselined;
        totals.created += report.created;
        totals.mismatches += report.receiptMismatches.length;
        totals.afterCutoverWithoutReceipt += report.afterCutoverWithoutReceipt;
    }
    if (args.requireComplete) {
        if (totals.toCreate || totals.mismatches) refusals.add('Baseline stopped: payment receipts are incomplete');
        if (totals.afterCutoverWithoutReceipt) refusals.add('Baseline stopped: transactions after the cutover have no receipt; stop and tell the owner');
    }
    if (args.report) fs.writeFileSync(args.report, JSON.stringify(reports, null, 2));
    await admin.app().delete();
    for (const refusal of refusals) console.error(refusal);
    if (refusals.size) process.exitCode = 1;
    console.log(`Totals: ${uids.length} user(s), ${totals.skipped} skipped, ${totals.transactions} transactions, `
        + `${totals.alreadyBaselined} already had receipts, ${totals.toCreate} to create, ${totals.created} created, ${totals.mismatches} mismatches, `
        + `${totals.afterCutoverWithoutReceipt} after cutover without receipts`);
}

main().catch(() => {
    console.error('Baseline stopped: an unexpected error (details withheld)');
    process.exit(1);
});
