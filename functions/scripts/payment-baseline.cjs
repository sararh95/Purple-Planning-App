#!/usr/bin/env node
/**
 * Payment receipt baseline (BL-O134) — see functions/src/paymentBaseline.ts.
 *
 *   node functions/scripts/payment-baseline.cjs --project <id> (--user <uid> ... | --all-users)
 *        [--apply] [--quiet-minutes 15] [--report baseline-report.json] [--require-complete]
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
const admin = require('firebase-admin');
const { planPaymentBaseline, applyPaymentBaseline } = require('../lib/paymentBaseline');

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
    const args = parse(process.argv.slice(2));
    const emulator = process.env.FIRESTORE_EMULATOR_HOST;
    if (emulator && !args.project.startsWith('demo-')) throw new Error('Emulator runs must use a demo- project');
    if (!emulator) {
        const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
        const keyProject = keyFile && JSON.parse(fs.readFileSync(keyFile, 'utf8')).project_id;
        if (keyProject !== args.project) throw new Error(`Credentials are for project ${keyProject}, not ${args.project}`);
    }
    admin.initializeApp({ projectId: args.project });
    const db = admin.firestore();

    const uids = args.allUsers ? (await db.collection('users').listDocuments()).map(d => d.id) : args.users;
    console.log(`${args.apply ? 'APPLY' : 'DRY RUN'} on project ${args.project}, ${uids.length} user(s)`);
    const reports = [];
    let failed = false;
    for (const uid of uids) {
        const lifecycle = (await db.doc(`_accountLifecycle/${uid}`).get()).data();
        if (lifecycle?.clearing) { console.log(`- ${uid}: account is being cleared, skipped`); continue; }
        const plan = await planPaymentBaseline(db, uid);
        let report = plan.report;
        const quietSince = Date.now() - args.quietMinutes * 60000;
        const latest = report.latestTransactionWrite && Date.parse(report.latestTransactionWrite);
        if (args.apply && latest && latest > quietSince) {
            console.log(`- ${uid}: a transaction was written at ${report.latestTransactionWrite}, inside the ${args.quietMinutes}-minute quiet window. NOT applied.`);
            failed = true;
        } else if (args.apply) {
            report = await applyPaymentBaseline(db, uid, plan);
            if (report.fingerprintAfter !== report.fingerprintBefore) {
                console.log(`- ${uid}: ⚠ user data other than receipts changed while the baseline ran — writes were not frozen.`);
                failed = true;
            }
            if (report.changedSincePlan.length) failed = true;
        }
        if (args.requireComplete && (report.toCreate || report.receiptMismatches.length)) {
            console.log(`- ${uid}: NOT baselined — ${report.toCreate} transaction(s) without a receipt, ${report.receiptMismatches.length} mismatched.`);
            failed = true;
        }
        reports.push(report);
        console.log(`- ${uid}: ${report.transactions} transactions, ${report.alreadyBaselined} already had receipts, `
            + `${report.toCreate} to create${args.apply ? `, ${report.created} created` : ''}`);
        for (const [label, list] of [
            ['receipt mismatches', report.receiptMismatches], ['rule differences (legacy figure recorded)', report.ruleDifferences],
            ['missing targets', report.missingTargets], ['BNPL plan drift (not repaired)', report.bnplPlanDrift],
            ['debts floored at zero', report.zeroFlooredDebts], ['changed since plan (skipped, rerun)', report.changedSincePlan],
        ]) if (list.length) console.log(`    ${label}: ${list.length}\n${list.map(x => `      ${JSON.stringify(x)}`).join('\n')}`);
    }
    if (args.report) fs.writeFileSync(args.report, JSON.stringify(reports, null, 2));
    if (failed) { console.error('Baseline did not complete cleanly — see above.'); process.exitCode = 1; }
    await admin.app().delete();
}

main().catch(error => { console.error(error.message); process.exit(1); });
