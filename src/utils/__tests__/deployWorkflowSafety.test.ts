import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const modes = ['check', 'export', 'baseline-dry-run', 'baseline-apply', 'deploy', 'shapes-count', 'orphans-dry-run'];
const targets = ['everything', 'functions-only', 'hosting-only', 'rules-and-indexes-only', 'waiting-payments-only'];
const refs = ['refs/heads/main', 'refs/heads/other', 'refs/tags/main'];
const confirmations = ['', 'deploy', 'baseline', 'DEPLOY', 'BASELINE', ' deploy', 'baseline ', 'deploy\n'];
const contactGuard = 'Refuse a hosting deploy without a contact email';
const refGuard = 'Refuse a run off main';
const confirmGuard = 'Refuse an unconfirmed write';
const ciGuard = 'Require successful main CI';
const baselineGate = 'Refuse to deploy functions before the payment baseline';
const deletionGate = 'Refuse a functions deploy that would delete a live function';
const backup = 'Export Firestore (backup)';
const contactCondition = "inputs.mode == 'deploy' && (inputs.targets == 'everything' || inputs.targets == 'hosting-only')";
const functionCondition = "inputs.mode == 'deploy' && (inputs.targets == 'everything' || inputs.targets == 'functions-only')";
const confirmCondition = "inputs.mode == 'deploy' || inputs.mode == 'baseline-apply'";
const ciCondition = `${confirmCondition} || inputs.mode == 'export' || inputs.mode == 'shapes-count' || inputs.mode == 'orphans-dry-run' || inputs.mode == 'rehearsal-compare'`;
const contactRefusal = 'CONTACT_EMAIL secret is empty: add it before deploying the website';
const refRefusal = 'Deploy workflow runs only from main';
const confirmRefusal = 'Type the exact confirmation for this mode';
const ciRefusal = 'Deploy only a commit whose main CI passed';
const guardSteps = { contact: contactGuard, ref: refGuard, confirm: confirmGuard, ci: ciGuard };
type GuardCase = { label: string; setup: string; checks: Array<[keyof typeof guardSteps, string]> };
const action = {
    checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7',
    node: 'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6',
    gcloud: 'google-github-actions/setup-gcloud@e427ad8a34f8676edf47cf7d7925499adf3eb74f # v2',
    artifact: 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4',
};

function readWorkflow(file: string): string {
    return readFileSync(new URL(`../../../.github/workflows/${file}.yml`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
}

function job(workflow: string, name: string): string {
    return workflow.split('\njobs:\n')[1]?.split(new RegExp(`^  ${name}:\\s*$`, 'm'))[1]
        ?.split(/^ {2}\w[\w-]*: *$/m)[0] ?? '';
}

function steps(jobText: string): string[] {
    return jobText.split(/^ {6}- (?=\w+:)/m).slice(1);
}

function script(step: string): string {
    const run = /(?:^|\n {8})run:[ \t]*([^\n]*)/.exec(step);
    if (!run) return '';
    if (!/^[|>]/.test(run[1])) return run[1];
    const lines = step.slice(run.index + run[0].length + 1).split('\n');
    const body: string[] = [];
    for (const line of lines) {
        if (line && !line.startsWith('          ')) break;
        body.push(line.slice(10));
    }
    return body.join(run[1].startsWith('>') ? ' ' : '\n').trimEnd();
}

function block(workflow: string, name: string): string[] {
    const body = workflow.match(new RegExp(`^${name}: *\\n((?:  [^\\n]*\\n)+)`, 'm'))?.[1] ?? '';
    return body.split('\n').filter(line => /^ {2}\S/.test(line));
}

const deploy = readWorkflow('deploy');
const deployJob = job(deploy, 'deploy');
const deploySteps = steps(deployJob);
const indexOf = (name: string) => deploySteps.findIndex(step => step.startsWith(`name: ${name}\n`));
const named = (name: string) => deploySteps[indexOf(name)] ?? '';
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

// Input to the jq stub represents only JSON decoding. The real guard still
// selects the repository workflow, verifies the run and decides when to poll.
const shellHarness = String.raw`
unset SECONDS
export GITHUB_API_URL=https://api.invalid
export GITHUB_REPOSITORY=synthetic-owner/synthetic-repo
export GITHUB_SHA=1111111111111111111111111111111111111111
export GH_TOKEN=fixture-token
export GITHUB_EVENT_PATH=
poll=0
mock_elapsed=0
fixture=success

run_row() {
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9"
}
valid_run() {
    run_row .github/workflows/ci.yml push main "$GITHUB_SHA" "$@"
}
curl() {
    if [[ "$fixture" == deadline-edge ]]; then
        local arg previous='' limit=unset
        for arg in "$@"; do
            if [[ "$previous" == --max-time ]]; then limit=$arg; break; fi
            previous=$arg
        done
        printf '%s\n' "$limit" > curl-calls
        return 22
    fi
    local command_line=" $* "
    [[ "$command_line" == *" --fail "* &&
       "$command_line" == *" branch=main "* &&
       "$command_line" == *" event=push "* &&
       "$command_line" == *" head_sha=$GITHUB_SHA "* &&
       "$command_line" == *" Bearer $GH_TOKEN "* &&
       "$command_line" == *" $GITHUB_API_URL/repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs "* ]] || return 2
    case "$fixture" in
        api-error) printf '%s\n' 'synthetic API error detail' >&2; return 22 ;;
        wrong-workflow) run_row .github/workflows/other.yml push main "$GITHUB_SHA" 2026-12-12T22:00:00Z 10 1 completed success; return ;;
        pull-request) run_row .github/workflows/ci.yml pull_request main "$GITHUB_SHA" 2026-12-12T22:00:00Z 10 1 completed success; return ;;
        wrong-sha) run_row .github/workflows/ci.yml push main 999 2026-12-12T22:00:00Z 10 1 completed success; return ;;
        wrong-branch) run_row .github/workflows/ci.yml push feature "$GITHUB_SHA" 2026-12-12T22:00:00Z 10 1 completed success; return ;;
        newer-failure)
            valid_run 2026-12-12T21:00:00Z 9 1 completed success
            valid_run 2026-12-12T22:00:00Z 10 1 completed failure
            return ;;
        failed-rerun)
            valid_run 2026-12-12T22:00:00Z 10 2 completed failure
            valid_run 2026-12-12T22:00:00Z 10 1 completed success
            return ;;
        none-then-success) (( poll == 0 )) && return 0 ;;
        queued-then-success|running-then-success|requested-then-success|pending-then-success|waiting-then-success|queued-timeout|pending-timeout)
            if [[ "$fixture" == *-timeout ]] || (( poll == 0 )); then
                local state=queued
                case "$fixture" in
                    running-then-success) state=in_progress ;;
                    requested-then-success) state=requested ;;
                    pending-*) state=pending ;;
                    waiting-then-success) state=waiting ;;
                esac
                valid_run 2026-12-12T22:00:00Z 10 1 "$state" ''
                return
            fi ;;
    esac
    valid_run 2026-12-12T22:00:00Z 10 1 completed success
}
jq() {
    if [[ "$1" == -e && "$2" == --arg && "$3" == expected && "$5" == '.inputs.confirm == $expected' ]]; then
        local payload
        IFS= read -r payload < "$6"
        [[ "$payload" == "{\"inputs\":{\"confirm\":\"$4\"}}" ]]
        return
    fi
    if [[ "$1" == -r && "$2" == '.workflow_runs[] | [.path, .event, .head_branch, .head_sha, .created_at, .id, .run_attempt, .status, .conclusion] | @tsv' ]]; then
        local row
        while IFS= read -r row; do printf '%s\n' "$row"; done
        return 0
    fi
    return 2
}
sleep() {
    [[ "$1" =~ ^[0-9]+$ && "$1" -gt 0 ]] || exit 91
    mock_elapsed=$((mock_elapsed + $1))
    (( mock_elapsed <= 1200 )) || exit 92
    SECONDS=$mock_elapsed
    poll=$((poll + 1))
    if [[ "$fixture" == pending-timeout ]]; then
        SECONDS=$deadline
        printf 'deadline reached after polling\n' > clock-event
    fi
}

expect_guard() {
    local file="$1" expected_code="$2" expected_output="$3" output code
    (
        set -e -o pipefail
        if [[ "$fixture" == deadline-edge ]]; then
            set -T
            trap 'if [[ "$BASH_COMMAND" == remaining=* ]]; then
                SECONDS=$deadline
                printf "deadline reached inside loop\n" > clock-event
                trap - DEBUG
            fi' DEBUG
        fi
        source "./$file"
    ) > guard-output 2>&1
    code=$?
    IFS= read -r -d '' output < guard-output || :
    if [[ -n "$expected_output" ]]; then expected_output+=$'\n'; fi
    [[ "$code" == "$expected_code" && "$output" == "$expected_output" ]] || return 1
    case "$fixture" in
        pending-timeout) [[ -s clock-event ]] ;;
        deadline-edge)
            if [[ -s curl-calls ]]; then
                IFS= read -r limit < curl-calls
                printf 'curl called after deadline with --max-time %s\n' "$limit"
            fi
            [[ -s clock-event && ! -s curl-calls ]] ;;
    esac
}
`;

function runIsolatedBash(harness: string, fixtures: Record<string, string>) {
    const directory = mkdtempSync(join(tmpdir(), 'deploy-guards-'));
    const files: string[] = [];
    try {
        for (const [name, contents] of Object.entries({ ...fixtures, harness })) {
            writeFileSync(join(directory, name), contents);
            files.push(name);
        }
        return spawnSync('bash', ['--noprofile', '--norc', '-c',
            'exec env -i HOME="$PWD" TMP="$PWD" PATH="$PWD" "$BASH" --noprofile --norc harness'],
        { cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' } });
    } finally {
        for (const file of files) unlinkSync(join(directory, file));
        rmdirSync(directory);
    }
}

function checkGuards(cases: GuardCase[]) {
    const fixtures: Record<string, string> = { 'guard-output': '', 'clock-event': '', 'curl-calls': '' };
    for (const [guard, name] of Object.entries(guardSteps)) {
        fixtures[`guard-${guard}`] = script(named(name)) || 'exit 98';
    }
    for (const [n, value] of confirmations.entries()) {
        fixtures[`event-${n}.json`] = `${JSON.stringify({ inputs: { confirm: value } })}\n`;
    }
    const commands = cases.map(({ label, setup, checks }) => {
        const guards = checks.map(([guard, refusal]) =>
            `expect_guard guard-${guard} ${refusal ? 1 : 0} ${shellQuote(refusal)} || passed=0`);
        return `${setup}\npassed=1\n${guards.join('\n')}\nprintf '%s %s\\n' "$passed" ${shellQuote(label)}`;
    });
    const result = runIsolatedBash(`${shellHarness}\n${commands.join('\n')}\n`, fixtures);
    const output = result.stdout?.split('\n') ?? [];
    const passed = new Set(output.filter(line => line.startsWith('1 ')).map(line => line.slice(2)));
    for (const line of output.filter(line => line.startsWith('curl called after deadline'))) console.info(line);
    for (const { label } of cases) console.info(`${passed.has(label) ? 'PASS' : 'FAIL'} ${label}`);
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(cases.filter(({ label }) => !passed.has(label)).map(({ label }) => label)).toEqual([]);
}

it('keeps the production workflows gated and baseline diagnostics private', () => {
    const smoke = readWorkflow('prod-smoke');
    const smokeJob = job(smoke, 'smoke');
    const configJob = job(smoke, 'config');
    const uses = (workflow: string) => [...workflow.matchAll(/^\s+(?:- )?uses: ([^\n]+)$/gm)].map(match => match[1]).sort();
    const pinned = (workflow: string, expected: string[]) => uses(workflow).join('\n') === expected.sort().join('\n');
    const failures: string[] = [];
    function check(label: string, passed: boolean) {
        console.info(`${passed ? 'PASS' : 'FAIL'} ${label}`);
        if (!passed) failures.push(label);
    }

    check('deploy uses only the exact pinned actions', pinned(deploy, [action.checkout, action.node, action.gcloud]));
    check('production smoke uses only the exact pinned actions', pinned(smoke, [action.checkout, action.node, action.gcloud, action.artifact]));
    check('only signed-out production smoke uploads an artifact', pinned(smokeJob, [action.checkout, action.node, action.artifact])
        && !deploy.includes('actions/upload-artifact'));
    check('deploy grants exactly contents read and actions read', block(deploy, 'permissions').sort().join('\n') === '  actions: read\n  contents: read');
    for (const [label, workflow] of [['deploy', deploy], ['production smoke', smoke]]) {
        check(`${label} is manual only`, block(workflow, 'on').join('\n') === '  workflow_dispatch:');
    }
    check('deploy and config require production approval and signed-out smoke has no environment',
        /^ {4}environment: production$/m.test(deployJob) && /^ {4}environment: production$/m.test(configJob)
        && !/^ {4}environment:/m.test(smokeJob));
    check('deploy timeout is 60 minutes', /^ {4}timeout-minutes: 60$/m.test(deployJob));
    check('deploy scripts contain no Actions expressions', !deploySteps.some(step => script(step).includes('${{')));
    check('production smoke scripts contain no Actions expressions', ![...steps(configJob), ...steps(smokeJob)].some(step => script(step).includes('${{')));
    check('payment baseline has no report argument or step summary output', Boolean(named('Payment baseline'))
        && !/--report|GITHUB_STEP_SUMMARY/.test(script(named('Payment baseline'))));

    const order = [contactGuard, refGuard, 'Refuse a bad database name', confirmGuard, ciGuard].map(indexOf);
    check('contact, ref, database, confirmation and CI guards are the first five steps, then checkout', order.join(',') === '0,1,2,3,4'
        && deploySteps[5]?.startsWith('uses: actions/checkout@') === true);
    for (const [name, condition] of [[contactGuard, contactCondition], [refGuard, ''], [confirmGuard, confirmCondition], [ciGuard, ciCondition]]) {
        check(`${name} has the exact condition`, indexOf(name) >= 0
            && (named(name).match(/^ {8}if: (.+)$/m)?.[1] ?? '') === condition);
    }
    const backupIndex = indexOf(backup);
    const checkoutIndex = deploySteps.findIndex(step => step.startsWith('uses: actions/checkout@'));
    const firstDeployIndex = deploySteps.findIndex(step => /\bfirebase deploy --only /.test(script(step)));
    check('both read-only functions checks precede the backup and first deploy', checkoutIndex >= 0
        && [baselineGate, deletionGate].every(name => indexOf(name) > checkoutIndex && indexOf(name) < backupIndex)
        && firstDeployIndex > backupIndex);
    const functionsDeploy = indexOf('Deploy functions');
    check('both functions checks repeat immediately before the functions deploy', functionsDeploy >= 2
        && deploySteps[functionsDeploy - 2].startsWith(`name: ${baselineGate}\n`)
        && deploySteps[functionsDeploy - 1].startsWith(`name: ${deletionGate}\n`)
        && deploySteps[functionsDeploy - 2].match(/^ {8}if: (.+)$/m)?.[1] === functionCondition
        && deploySteps[functionsDeploy - 1].match(/^ {8}if: (.+)$/m)?.[1] === functionCondition);
    expect(failures).toEqual([]);
});

it('deploys Storage rules only with Firestore rules and indexes', () => {
    const rulesStep = named('Deploy rules and indexes');
    expect(rulesStep.match(/^ {8}if: (.+)$/m)?.[1]).toBe(
        "inputs.mode == 'deploy' && (inputs.targets == 'everything' || inputs.targets == 'rules-and-indexes-only')",
    );
    expect(script(rulesStep).match(/^firebase deploy --only (\S+)/)?.[1]?.split(',')).toEqual([
        'firestore:rules', 'firestore:indexes', 'storage',
    ]);
    const storageSteps = deploySteps.filter(step =>
        /\bfirebase deploy --only (?:[^,\s]+,)*storage(?=,|\s|$)/.test(script(step)));
    expect(storageSteps).toEqual([rulesStep]);
});

it('can deploy waitingPayments alone, so that the payment trigger is not touched (BL-101)', () => {
    const offered = deploy.match(/^ {6}targets:\n(?: {8}.*\n)*? {8}options:\n((?: {10}- .*\n)+)/m)?.[1];
    expect(offered?.trimEnd().split('\n')).toEqual(targets.map(target => `          - ${target}`));
    const oneFunction = named('Deploy only waitingPayments');
    expect(oneFunction.match(/^ {8}if: (.+)$/m)?.[1]).toBe("inputs.mode == 'deploy' && (inputs.targets == 'waiting-payments-only')");
    // Exact: one function by name, and no --force.
    expect(script(oneFunction)).toBe('firebase deploy --only functions:waitingPayments --project purple-planning --non-interactive');
    expect(indexOf('Deploy only waitingPayments')).toBeGreaterThan(indexOf(backup));
    // The backup runs for every deploy, whatever the target is.
    expect(named(backup).match(/^ {8}if: (.+)$/m)?.[1]).toBe("inputs.mode == 'export' || inputs.mode == 'baseline-apply' || inputs.mode == 'deploy'");
    expect(named('Payment baseline').match(/^ {8}if: (.+)$/m)?.[1]).toBe("inputs.mode == 'baseline-dry-run' || inputs.mode == 'baseline-apply'");
    // Firebase selects by name, so exactly one export may have this name.
    const exported = readFileSync(new URL('../../../functions/src/index.ts', import.meta.url), 'utf8');
    expect(exported.match(/^export \{[^}]*\bwaitingPayments\b[^}]*\}/gm)).toHaveLength(1);
    // Every step that changes production has its exact targets, so this target reaches one of them only.
    const publishes = deploySteps.filter(step => /\bfirebase deploy\b/.test(script(step)));
    expect(publishes.map(step => step.match(/^ {8}if: (.+)$/m)?.[1])).toEqual([
        "inputs.mode == 'deploy' && (inputs.targets == 'everything' || inputs.targets == 'rules-and-indexes-only')",
        functionCondition,
        "inputs.mode == 'deploy' && (inputs.targets == 'waiting-payments-only')",
        contactCondition,
    ]);
});

// Every mode, target and ref still exercises all eight confirmations. One
// Bash batch per combination keeps each test within the default test timeout.
const matrix = modes.flatMap(mode => targets.flatMap(target => refs.map(ref => ({ mode, target, ref }))));
it.each(matrix)('checks deploy guards for $mode/$target/$ref', ({ mode, target, ref }) => {
    const writes = mode === 'deploy' || mode === 'baseline-apply';
    const contactNeeded = mode === 'deploy' && ['everything', 'hosting-only'].includes(target);
    const cases = confirmations.map((value, n): GuardCase => {
        const checks: GuardCase['checks'] = [['ref', ref === 'refs/heads/main' ? '' : refRefusal]];
        if (contactNeeded) checks.push(['contact', '']);
        if (writes) checks.push(['confirm', value === (mode === 'deploy' ? 'deploy' : 'baseline') ? '' : confirmRefusal]);
        if (writes || mode === 'export' || mode === 'shapes-count' || mode === 'orphans-dry-run') checks.push(['ci', '']);
        return {
            label: `guards ${mode}/${target}/${ref}/confirm #${n}`,
            setup: `CONTACT_EMAIL=owner@example.invalid; GITHUB_REF=${shellQuote(ref)}; MODE=${mode}; GITHUB_EVENT_PATH=event-${n}.json; fixture=success; SECONDS=0`,
            checks,
        };
    });
    checkGuards(cases);
});

it('refuses a hosting deploy with an empty contact address', () => {
    checkGuards([{ label: 'hosting guard refuses an empty contact address', setup: 'CONTACT_EMAIL=', checks: [['contact', contactRefusal]] }]);
});

it.each([
    ['wrong-workflow', false], ['pull-request', false], ['wrong-sha', false], ['wrong-branch', false],
    ['newer-failure', false], ['failed-rerun', false], ['none-then-success', true],
    ['queued-then-success', true], ['running-then-success', true], ['queued-timeout', false],
    ['api-error', false], ['success', true],
    ['requested-then-success', true], ['pending-then-success', true], ['waiting-then-success', true],
    ['pending-timeout', false], ['deadline-edge', false],
] as const)('checks main CI guard fixture %s', (name, accepts) => {
    checkGuards([{ label: `main CI guard fixture ${name}`, setup: `fixture=${name}; poll=0; SECONDS=0`, checks: [['ci', accepts ? '' : ciRefusal]] }]);
});

it.each([
    ['only a composite index is ready', { usesAncestorConfig: true }, false],
    ['the userId field index is ready', { indexes: [{ queryScope: 'COLLECTION_GROUP', state: 'READY' }] }, true],
    ['the userId field index is creating', { indexes: [{ queryScope: 'COLLECTION_GROUP', state: 'CREATING' }] }, false],
] as const)('checks the bnpl_plans single-field index when %s', (name, indexConfig, ready) => {
    const probeStep = steps(job(readWorkflow('prod-smoke'), 'config'))
        .find(step => step.startsWith('name: Check production configuration\n')) ?? '';
    const stubs = String.raw`
SA=fixture-key
RUNNER_TEMP="$PWD"
gcloud() {
    if [[ "$2" == print-access-token ]]; then printf 'fixture-token\n'; fi
}
curl() {
    local body url
    for url in "$@"; do :; done
    case "$url" in
        'https://firestore.googleapis.com/v1/projects/purple-planning/databases/(default)/collectionGroups/bnpl_plans/indexes')
            IFS= read -r body < composite.json ;;
        'https://firestore.googleapis.com/v1/projects/purple-planning/databases/(default)/collectionGroups/bnpl_plans/fields/userId')
            IFS= read -r body < field.json ;;
        'https://firebase.googleapis.com/v1beta1/projects/purple-planning/webApps?pageSize=1')
            body='{"apps":[{"appId":"fixture"}]}' ;;
        *) return 22 ;;
    esac
    printf '%s\n200' "$body"
}
jq() {
    local body ready_entry='{"queryScope":"COLLECTION_GROUP","state":"READY"}'
    IFS= read -r body
    case "$2" in
        '.indexes | type == "array" and any(.[]; .queryScope == "COLLECTION_GROUP" and .state == "READY")')
            [[ "$body" == '{"indexes":['*"$ready_entry"* ]] ;;
        '.indexConfig.indexes | type == "array" and any(.[]; .queryScope == "COLLECTION_GROUP" and .state == "READY")')
            [[ "$body" == '{"indexConfig":{"indexes":['*"$ready_entry"* ]] ;;
        '.apps | type == "array" and length > 0') [[ "$body" == '{"apps":[{'* ]] ;;
        *) return 2 ;;
    esac
}
`;
    const result = runIsolatedBash(`${stubs}\nset -e -o pipefail\n${script(probeStep)}\n`, {
        'composite.json': `${JSON.stringify({ indexes: ready ? [] : [{ queryScope: 'COLLECTION_GROUP', state: 'READY' }] })}\n`,
        'field.json': `${JSON.stringify({ indexConfig })}\n`,
        'sa.json': '',
    });
    const status = ready ? 0 : 1;
    const stdout = `${ready ? 'OK' : 'NOT OK'} bnpl_plans collection-group index\nOK web app registered\n`;
    const pass = result.status === status && result.stdout === stdout && result.stderr === '';
    console.info(`${pass ? 'PASS' : 'FAIL'} single-field index probe when ${name}`);
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({ status, stdout, stderr: '' });
});
