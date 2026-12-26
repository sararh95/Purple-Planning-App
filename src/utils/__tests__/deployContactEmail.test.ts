import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const message = 'CONTACT_EMAIL secret is empty: add it before deploying the website';
const hostingDeploy = "inputs.mode == 'deploy' && (inputs.targets == 'everything' || inputs.targets == 'hosting-only')";
const expectedScript = [
    'if [ -z "$CONTACT_EMAIL" ]; then',
    `  echo "${message}"`,
    '  exit 1',
    'fi',
].join('\n');
const secret = '${{ secrets.CONTACT_EMAIL }}';

function bindsContactEmail(step: string, variable: string): boolean {
    const env = step.match(/^ {8}env:\n((?: {10}[^\n]*\n?)+)/m)?.[1] ?? '';
    return env.split('\n').some(line => line.trim() === `${variable}: ${secret}`);
}

function deploySteps(workflow: string): string[] {
    const withoutComments = workflow.split(/\r?\n/).filter(line => !line.trimStart().startsWith('#')).join('\n');
    const deployJob = withoutComments.split(/^ {2}[^ \n][^:\n]*:[ \t]*$/m)
        .find(job => /^ {4}steps:[ \t]*$/m.test(job) && /\bfirebase deploy --only /.test(job));
    // Include unnamed uses/run steps, since anything before the guard is a failure.
    return deployJob?.split(/^ {6}- (?=\w+:)/m).slice(1) ?? [];
}

it('requires a contact email before a hosting deploy and passes it to the build', () => {
    const workflow = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
    const steps = deploySteps(workflow);
    const guardIndex = steps.findIndex(step => /^ {10}CONTACT_EMAIL:/m.test(step));
    const guard = steps[guardIndex] ?? '';
    const condition = guard.match(/^ {8}if: (.+)$/m)?.[1]?.trim() ?? '';
    const script = guard.match(/^ {8}run: \|\n((?: {10}[^\n]*\n?)+)/m)?.[1]
        ?.trimEnd().split('\n').map(line => line.slice(10)).join('\n');
    const backupIndex = steps.findIndex(step => step.startsWith('name: Export Firestore (backup)'));
    const deployIndexes = steps.flatMap((step, index) => /\bfirebase deploy --only /.test(step) ? [index] : []);
    const deployCommands = steps.flatMap(step => step.match(/\bfirebase deploy --only \S+/g) ?? []);
    const hostingBuilds = steps.filter(step => /^ {10}npm run build$/m.test(step));

    const failures: string[] = [];
    const check = (label: string, passed: boolean) => {
        console.info(`${passed ? 'PASS' : 'FAIL'} ${label}`);
        if (!passed) failures.push(label);
    };
    check('Deploy job starts with the contact email guard', guardIndex === 0);
    check('Guard is conditional on deploy mode with everything or hosting-only targets', condition === hostingDeploy);
    check('Guard binds CONTACT_EMAIL to the repository secret', bindsContactEmail(guard, 'CONTACT_EMAIL'));

    // Check the full body before passing it to Bash. Never run other workflow commands.
    let emptyRejected = script === expectedScript;
    let setAccepted = emptyRejected;
    let method = 'script text';
    if (script === expectedScript) {
        const run = (email: string) => spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
            encoding: 'utf8',
            env: { ...process.env, BASH_ENV: '', ENV: '', CONTACT_EMAIL: email },
        });
        const empty = run('');
        if ((empty.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
            method = 'Bash';
            const set = run('owner@example.com');
            emptyRejected = empty.status === 1 && empty.stdout.trimEnd() === message;
            setAccepted = set.status === 0 && set.stdout === '';
        }
    }
    check(`Empty secret exits 1 with the expected message (${method})`, emptyRejected);
    check(`Set secret permits the workflow to continue (${method})`, setAccepted);
    check('The deploy steps are exactly rules, all functions, waitingPayments and hosting', deployCommands.join('\n') === [
        'firebase deploy --only firestore:rules,firestore:indexes,storage', 'firebase deploy --only functions',
        'firebase deploy --only functions:waitingPayments', 'firebase deploy --only hosting',
    ].join('\n'));
    check('Guard precedes the backup and every deploy step', guardIndex >= 0
        && backupIndex > guardIndex && deployIndexes.length === 4
        && deployIndexes.every(index => index > guardIndex));
    check('The only hosting build binds VITE_CONTACT_EMAIL to the repository secret', hostingBuilds.length === 1
        && bindsContactEmail(hostingBuilds[0], 'VITE_CONTACT_EMAIL'));

    expect(failures).toEqual([]);
});
