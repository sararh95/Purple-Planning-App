#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { SHAPE_IDS, SHAPES_LINE, TOTALS_LINE, BASELINE_IDS, COMPARE_NOTE, COMPARE_REFUSALS } = require('./public-log.cjs');

// These repair counts depend on transaction creation times, which a restore can change.
const CREATION_TIME_LABELS = new Set(['R1a', 'R1a2', 'R2', 'R2b']);

function stop(message) {
    process.stdout.write(`${message}\n`);
    process.exitCode = 1;
}

function run(tool, project, database) {
    const argv = [join(__dirname, `${tool}.cjs`), '--project', project, '--all-users'];
    // Omitting the flag selects (default). An explicit (default) is always refused.
    if (database !== undefined) argv.push('--database', database);
    const result = spawnSync(process.execPath, argv, {
        shell: false, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.error || result.status !== 0 || !result.stdout.endsWith('\n')) throw new Error();
    return result.stdout.split(/\r?\n/).slice(0, -1);
}

function readShapes(project, database) {
    const counts = new Map();
    for (const line of run('shapes-count', project, database)) {
        const match = SHAPES_LINE.exec(line);
        if (!match || counts.has(match[1])) throw new Error();
        const [, label, accounts, leftovers] = match;
        counts.set(label, [BigInt(accounts), BigInt(leftovers)]);
    }
    if (counts.size !== SHAPE_IDS.length) throw new Error();
    return counts;
}

function readBaseline(project, database) {
    const lines = run('payment-baseline', project, database);
    const match = lines.length === 1 && TOTALS_LINE.exec(lines[0]);
    if (!match) throw new Error();
    const [, skipped, transactions, receipts, toCreate, created, mismatches, afterCutover] = match.slice(1).map(BigInt);
    if (created !== 0n) throw new Error();
    return { skipped, counts: [transactions, receipts, toCreate, mismatches, afterCutover] };
}

function compare(project, database) {
    const copyShapes = readShapes(project, database);
    const liveShapes = readShapes(project);
    const copyBaseline = readBaseline(project, database);
    const liveBaseline = readBaseline(project);

    const shapeDifferences = SHAPE_IDS.filter(label => {
        const [copyAccounts, copyLeftovers] = copyShapes.get(label);
        const [liveAccounts, liveLeftovers] = liveShapes.get(label);
        return copyAccounts !== liveAccounts || copyLeftovers !== liveLeftovers;
    });
    const baselineDifferences = BASELINE_IDS.filter((_, index) => copyBaseline.counts[index] !== liveBaseline.counts[index]);
    const differences = new Set([...shapeDifferences, ...baselineDifferences]);
    const [transactions, receipts, toCreate, mismatches, afterCutover] = copyBaseline.counts;
    const passMoney = copyBaseline.skipped === 0n && liveBaseline.skipped === 0n
        && toCreate === 0n && mismatches === 0n && afterCutover === 0n
        && transactions === liveBaseline.counts[0] && receipts === liveBaseline.counts[1];
    const yesNo = pass => pass ? 'yes' : 'no';
    const output = [
        ...[...SHAPE_IDS, ...BASELINE_IDS].map(label => `Compare: ${label}: ${differences.has(label) ? 'differs' : 'same'}`),
        ...(differences.size ? [COMPARE_NOTE] : []),
        `PASS-data: ${yesNo(shapeDifferences.length === 0)}`,
        `PASS-data-without-creation-time-labels: ${yesNo(shapeDifferences.every(label => CREATION_TIME_LABELS.has(label)))}`,
        `PASS-money: ${yesNo(passMoney)}`,
    ];
    process.stdout.write(`${output.join('\n')}\n`);
}

function main(argv) {
    if (argv.some(arg => arg.startsWith('--database') && arg !== '--database')) return stop(COMPARE_REFUSALS.database);
    const databaseFlag = argv.indexOf('--database');
    const database = databaseFlag < 0 ? undefined : argv[databaseFlag + 1];
    if (argv.lastIndexOf('--database') !== databaseFlag || database?.length !== 11 || !/^r0-[0-9]{8}$/.test(database)) {
        return stop(COMPARE_REFUSALS.database);
    }
    const projectFlag = argv.indexOf('--project');
    const project = projectFlag < 0 ? undefined : argv[projectFlag + 1];
    if (!project || project.startsWith('-') || argv.length !== 4) return stop(COMPARE_REFUSALS.project);
    try {
        compare(project, database);
    } catch {
        stop(COMPARE_REFUSALS.tool);
    }
}

main(process.argv.slice(2));
