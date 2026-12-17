import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const shapesCondition = "inputs.mode == 'shapes-count'";
const setupCommand = ['npm ci --prefix functions', 'npm --prefix functions run build'];
const publicLog = 'node functions/scripts/public-log.cjs --step';
const shapesCommand = `${publicLog} shapes -- node functions/scripts/shapes-count.cjs --project purple-planning --all-users`;
const baselineCommand = 'node functions/scripts/payment-baseline.cjs';
const exportCommand = 'gcloud firestore export "$dest" --project purple-planning --quiet';
const exportIndex = String.raw`printf '%s\n' "$dest" | gcloud storage cp - "gs://purple-planning-backups-before-subscription/_index/run\${GITHUB_RUN_ID}-\${GITHUB_RUN_ATTEMPT}.txt" >/dev/null 2>&1 || { echo "Export index: failed"; exit 1; }`.replaceAll('\\${', '${');

function parseSteps(source: string) {
    return source.split(/^ {6}- (?=\w+:)/m).slice(1).map(text => ({
        text,
        name: /^name: (.+)$/m.exec(text)?.[1] ?? text.split('\n')[0],
        condition: /^ {8}if: (.+)$/m.exec(text)?.[1],
        commands: text.split('\n').flatMap(line => {
            const command = /^ {8}run: (?![|>])(.+)$|^run: (?![|>])(.+)$|^ {10}(\S.*)$/.exec(line);
            return command ? [command[1] ?? command[2] ?? command[3]] : [];
        }),
    }));
}

const steps = parseSteps(workflow);

it('adds the shapes-count mode to the main CI gate', () => {
    expect(workflow).toMatch(/^ {8}options: \[[^\n]*\bshapes-count\b[^\n]*\]$/m);
    expect(steps.find(step => step.name === 'Require successful main CI')?.condition?.split(' || ')).toContain(shapesCondition);
});

it('installs and builds functions before running shapes count only through the public log', () => {
    const shapesSteps = steps.filter(step => step.condition === shapesCondition);
    expect(shapesSteps.map(step => step.commands)).toEqual([setupCommand, [shapesCommand]]);
    expect(workflow.match(/functions\/scripts\/shapes-count\.cjs\b/g)).toHaveLength(1);
});

it('wraps all three baseline calls and the only Firestore export and saves its index privately', () => {
    const calls = steps.flatMap(step => step.commands);
    expect(workflow.match(/functions\/scripts\/payment-baseline\.cjs\b/g)).toHaveLength(3);
    expect(calls.filter(command => command.includes(baselineCommand))).toEqual([
        `${publicLog} baseline -- ${baselineCommand} --project purple-planning --all-users --require-complete`,
        `${publicLog} baseline -- ${baselineCommand} "\${args[@]}"`,
        `${publicLog} baseline -- ${baselineCommand} --project purple-planning --all-users --require-complete`,
    ]);
    expect(workflow.match(/\bgcloud firestore export\b/g)).toHaveLength(1);
    const backup = steps.find(step => step.name === 'Export Firestore (backup)');
    expect(backup?.commands.slice(2)).toEqual([`${publicLog} export -- ${exportCommand}`, exportIndex]);
    expect(workflow).not.toContain('echo "Exported to');
});

function checkNoArtifacts(source: string) {
    expect(source).not.toMatch(/\bupload-artifact\b/);
}

function checkInputs(source: string) {
    const changed = parseSteps(source).filter(step => step.condition === shapesCondition || [
        'Require successful main CI', 'Export Firestore (backup)', 'Payment baseline',
        'Refuse to deploy functions before the payment baseline',
    ].includes(step.name));
    const inputs = changed.flatMap(step => [...step.text.matchAll(/\$\{\{\s*inputs\.([\w-]+)/g)].map(match => match[1]));
    expect(inputs.filter(input => input !== 'mode' && input !== 'targets')).toEqual([]);
}

function checkNoWriteMode(source: string) {
    const shared = [
        'Refuse a run off main', 'Require successful main CI', 'Authenticate', 'Sign gcloud in with the same key', 'Remove credentials',
        'run: npm install -g firebase-tools@15',
    ];
    for (const step of parseSteps(source)) {
        if (shared.includes(step.name) || /^uses: (?:actions\/(?:checkout|setup-node)|google-github-actions\/setup-gcloud)@/.test(step.name)) continue;
        if (step.condition === shapesCondition && [setupCommand.join('\n'), shapesCommand].includes(step.commands.join('\n'))) continue;

        // Existing non-shared steps must select named modes other than shapes-count.
        expect(step.condition, step.name).toMatch(/^inputs\.mode == '[\w-]+'(?: && \(inputs\.targets == '[\w-]+'(?: \|\| inputs\.targets == '[\w-]+')*\)|(?: \|\| inputs\.mode == '[\w-]+')*)$/);
        expect(step.condition, step.name).not.toContain(shapesCondition);
    }
}

const guards = [
    { name: 'no artifact upload', check: checkNoArtifacts, from: '      - name: Remove credentials',
        to: '      - uses: actions/upload-artifact@fixture\n      - name: Remove credentials' },
    { name: 'only mode and targets expressions in changed steps', check: checkInputs, from: '      - name: Export Firestore (backup)\n',
        to: '      - name: Export Firestore (backup)\n        env: ${{ inputs.confirm }}\n' },
    { name: 'no write step selectable in shapes-count mode', check: checkNoWriteMode, from: "if: inputs.mode == 'export' ||",
        to: `if: ${shapesCondition} || inputs.mode == 'export' ||` },
];

for (const { name, check, from, to } of guards) {
    it(`guards ${name} and rejects a mutated workflow`, () => {
        check(workflow);
        expect(workflow).toContain(from);
        const directory = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'deploy-shapes-'));
        const fixture = join(directory, 'deploy.yml');
        try {
            writeFileSync(fixture, workflow.replace(from, to));
            expect(() => check(readFileSync(fixture, 'utf8'))).toThrow();
        } finally {
            unlinkSync(fixture);
            rmdirSync(directory);
        }
    });
}
