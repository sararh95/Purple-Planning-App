import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const modes = ['check', 'export', 'baseline-dry-run', 'baseline-apply', 'deploy'];
const targets = ['everything', 'functions-only', 'hosting-only', 'rules-and-indexes-only'];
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
const ciCondition = `${confirmCondition} || inputs.mode == 'export'`;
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
        queued-then-success|running-then-success|queued-timeout)
            if [[ "$fixture" == queued-timeout ]] || (( poll == 0 )); then
                local state=queued
                [[ "$fixture" != running-then-success ]] || state=in_progress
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
}

expect_guard() {
    local file="$1" expected_code="$2" expected_output="$3" output code
    (set -e -o pipefail; source "./$file") > guard-output 2>&1
    code=$?
    IFS= read -r -d '' output < guard-output || :
    if [[ -n "$expected_output" ]]; then expected_output+=$'\n'; fi
    [[ "$code" == "$expected_code" && "$output" == "$expected_output" ]]
}
`;

function checkGuards(cases: GuardCase[]) {
    const directory = mkdtempSync(join(tmpdir(), 'deploy-guards-'));
    const files: string[] = [];
    function fixture(name: string, contents: string) {
        writeFileSync(join(directory, name), contents);
        files.push(name);
        return name;
    }
    try {
        fixture('guard-output', '');
        for (const [guard, name] of Object.entries(guardSteps)) {
            fixture(`guard-${guard}`, script(named(name)) || 'exit 98');
        }
        for (const [n, value] of confirmations.entries()) {
            fixture(`event-${n}.json`, `${JSON.stringify({ inputs: { confirm: value } })}\n`);
        }
        const commands = cases.map(({ label, setup, checks }) => {
            const guards = checks.map(([guard, refusal]) =>
                `expect_guard guard-${guard} ${refusal ? 1 : 0} ${shellQuote(refusal)} || passed=0`);
            return `${setup}\npassed=1\n${guards.join('\n')}\nprintf '%s %s\\n' "$passed" ${shellQuote(label)}`;
        });
        const harness = fixture('harness', `${shellHarness}\n${commands.join('\n')}\n`);
        const result = spawnSync('bash', ['--noprofile', '--norc', '-c',
            'exec env -i HOME="$PWD" TMP="$PWD" PATH="$PWD" "$BASH" --noprofile --norc "$1"', 'bash', harness],
        { cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' } });
        const passed = new Set(result.stdout?.split('\n').filter(line => line.startsWith('1 ')).map(line => line.slice(2)));
        for (const { label } of cases) console.info(`${passed.has(label) ? 'PASS' : 'FAIL'} ${label}`);
        expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
        expect(cases.filter(({ label }) => !passed.has(label)).map(({ label }) => label)).toEqual([]);
    } finally {
        for (const file of files) unlinkSync(join(directory, file));
        rmdirSync(directory);
    }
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

    const order = [contactGuard, refGuard, confirmGuard, ciGuard].map(indexOf);
    check('contact, ref, confirmation and CI guards are the first four steps, then checkout', order.join(',') === '0,1,2,3'
        && deploySteps[4]?.startsWith('uses: actions/checkout@') === true);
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
        if (writes || mode === 'export') checks.push(['ci', '']);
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
] as const)('checks main CI guard fixture %s', (name, accepts) => {
    checkGuards([{ label: `main CI guard fixture ${name}`, setup: `fixture=${name}; poll=0; SECONDS=0`, checks: [['ci', accepts ? '' : ciRefusal]] }]);
});
