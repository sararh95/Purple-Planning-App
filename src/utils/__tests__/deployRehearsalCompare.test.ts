import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const condition = "inputs.mode == 'rehearsal-compare'";
const deny = "inputs.mode != 'rehearsal-compare'";
const refusal = 'Refuse a bad database name';
const setup = 'Install and build functions for rehearsal compare';
const compare = 'Compare the rehearsal with live';
const gate = 'Require successful main CI';
const cleanup = 'Remove credentials';
const call = 'node functions/scripts/public-log.cjs --step rehearsal -- node functions/scripts/rehearsal-compare.cjs --project purple-planning --database "$db"';
const jq = 'jq -er \'.inputs.database | select(type == "string" and length == 11 and test("^r0-[0-9]{8}$"))\' "$GITHUB_EVENT_PATH"';

function parseSteps(source: string) {
    return source.split(/^ {6}- (?=\w+:)/m).slice(1).map(text => {
        const inline = /^(?: {8})?run: (?![|>])(.+)$/m.exec(text);
        const block = /^ {8}run: \|\n((?: {10}[^\n]*\n|\n)*)/m.exec(text);
        return {
            name: /^name: (.+)$/m.exec(text)?.[1] ?? text.split('\n')[0],
            condition: /^ {8}if: (.+)$/m.exec(text)?.[1],
            run: inline?.[1] ?? block?.[1].split('\n').map(line => line.slice(10)).join('\n').trim() ?? '',
        };
    });
}

function checkDatabaseInput(source: string) {
    expect(source).toMatch(/^ {6}database:\n(?: {8}[^\n]+\n)* {8}type: string\n/m);
    expect(source).not.toMatch(/\$\{\{\s*inputs(?:\.database|\[['"]database['"]\])/);
    const reads = parseSteps(source).filter(step => step.run.includes('.inputs.database'));
    expect(reads.map(step => step.name)).toEqual([refusal, compare]);
    expect(reads[0].run).toBe(`if ! ${jq} >/dev/null 2>&1; then\n  echo "The database name is not allowed"\n  exit 1\nfi`);
    expect(reads[1].run).toBe(`if ! db=$(${jq} 2>/dev/null); then\n  echo "The database name is not allowed"\n  exit 1\nfi\n${call}`);
}

function checkRefusalOrder(source: string) {
    const steps = parseSteps(source);
    const names = steps.map(step => step.name);
    const refuseAt = names.indexOf(refusal);
    expect(refuseAt).toBeGreaterThan(0);
    expect(names[refuseAt - 1]).toBe('Refuse a run off main');
    expect(refuseAt).toBeLessThan(names.indexOf('Authenticate'));
    expect(refuseAt).toBeLessThan(names.indexOf(gate));
    expect(steps.find(step => step.condition === condition)?.name).toBe(refusal);
}

function checkReachableSteps(source: string) {
    const knownModeCondition = /^inputs\.mode == '[\w-]+'(?: && \(inputs\.targets == '[\w-]+'(?: \|\| inputs\.targets == '[\w-]+')*\)|(?: \|\| inputs\.mode == '[\w-]+')*)$/;
    const shared = [
        'Refuse a run off main', gate, 'uses: actions/checkout', 'uses: actions/setup-node', 'Authenticate', cleanup,
    ];
    const excluded = new Map([
        ['run: npm install -g firebase-tools@15', deny],
        ['uses: google-github-actions/setup-gcloud', deny],
        ['Sign gcloud in with the same key', deny],
    ]);
    const normalName = (name: string) => name.startsWith('uses: ') ? name.split('@')[0] : name;
    const steps = parseSteps(source);
    const reachable = [];
    for (const step of steps) {
        const name = normalName(step.name);
        if (excluded.has(name)) {
            expect(step.condition?.toLowerCase(), name).toBe(excluded.get(name)?.toLowerCase());
        } else if (shared.includes(name)) {
            if (name === gate) expect(step.condition?.split(' || ')).toContain(condition);
            else if (name !== cleanup) expect(step.condition, name).toBeUndefined();
            reachable.push(name);
        } else if (step.condition?.toLowerCase() === condition) {
            expect(step.run).not.toMatch(/firestore (?:import|export)|databases (?:create|delete)|firebase deploy|--apply|baseline-apply|gcloud|gsutil|storage cp|\brules\b|upload-artifact|curl -X|--delete/);
            reachable.push(name);
        } else {
            expect(step.condition, name).toMatch(knownModeCondition);
            expect(step.condition?.toLowerCase(), name).not.toContain(condition);
        }
    }
    expect(reachable).toEqual(['Refuse a run off main', refusal, gate, ...shared.slice(2, -1), setup, compare, cleanup]);
    expect(steps.find(step => step.name === setup)?.run).toBe('npm ci --prefix functions\nnpm --prefix functions run build');
    expect(steps.find(step => step.name === compare)?.run.split('\n').at(-1)).toBe(call);
}

function checkCredentialCleanup(source: string) {
    expect(parseSteps(source).find(step => step.name === cleanup)?.condition).toBe('always()');
}

it('offers rehearsal compare behind the existing successful-main CI gate', () => {
    expect(workflow).toMatch(/^ {8}options: \[[^\n]*\brehearsal-compare\b[^\n]*\]$/m);
    expect(parseSteps(workflow).find(step => step.name === gate)?.condition?.split(' || ')).toContain(condition);
});

it('checks the original event JSON string before taking the database name out of jq', () => {
    checkDatabaseInput(workflow);
});

it('refuses an invalid database before CI or authentication', () => {
    checkRefusalOrder(workflow);
});

it('reaches only the approved rehearsal commands and shared setup', () => {
    checkReachableSteps(workflow);
    expect(workflow.match(/functions\/scripts\/shapes-count\.cjs\b/g)).toHaveLength(1);
    expect(workflow.match(/functions\/scripts\/payment-baseline\.cjs\b/g)).toHaveLength(3);
});

it('rejects database expression substitution', () => {
    checkDatabaseInput(workflow);
    const injected = workflow.replace(call, `${call}\n          echo ` + '${{ inputs.database }}');
    expect(() => checkDatabaseInput(injected)).toThrow();
});

it('rejects moving the refusal after credential setup', () => {
    checkRefusalOrder(workflow);
    const block = new RegExp(`^ {6}- name: ${refusal}\\n[\\s\\S]*?(?=^ {6}- )`, 'm').exec(workflow)?.[0];
    expect(block).toBeDefined();
    const moved = workflow.replace(block!, '').replace(`      - name: ${setup}`, `${block}      - name: ${setup}`);
    expect(() => checkRefusalOrder(moved)).toThrow();
});

it('always removes the local credentials and rejects an exclusion for rehearsal compare', () => {
    checkCredentialCleanup(workflow);
    const step = `      - name: ${cleanup}\n        if: always()`;
    expect(workflow).toContain(step);
    expect(() => checkCredentialCleanup(workflow.replace(step, `${step} && ${deny}`))).toThrow();
});

it('recognizes a mixed-case rehearsal exclusion on shared setup', () => {
    const step = `      - name: Sign gcloud in with the same key\n        if: ${deny}`;
    expect(workflow).toContain(step);
    checkReachableSteps(workflow.replace(step, step.replace('rehearsal-compare', 'Rehearsal-Compare')));
});

it.each([
    undefined, condition, `${condition} || inputs.mode == 'deploy'`,
    "inputs.mode == 'Rehearsal-Compare'", "inputs.mode == 'deploy' || inputs.mode == 'REHEARSAL-COMPARE'",
])('rejects a write step reachable under %s', stepCondition => {
    checkReachableSteps(workflow);
    const extra = ['      - name: Unexpected write', ...(stepCondition ? [`        if: ${stepCondition}`] : []),
        '        run: gcloud firestore databases delete'].join('\n');
    const injected = workflow.replace(`      - name: ${setup}`, `${extra}\n\n      - name: ${setup}`);
    expect(() => checkReachableSteps(injected)).toThrow();
});
