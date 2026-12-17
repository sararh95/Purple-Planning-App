import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const workflow = read('.github/workflows/deploy.yml');
const mode = "inputs.mode == 'orphans-dry-run'";
const setupName = 'Install and build functions for orphan dry run';
const runName = 'Report orphan cleanup candidates';
const command = 'node functions/scripts/public-log.cjs --step orphans -- node functions/scripts/orphan-cleanup.cjs --project purple-planning --bucket purple-planning.firebasestorage.app';
const steps = workflow.split(/^ {6}- (?=\w+:)/m).slice(1).map(text => ({
    text,
    name: /^name: (.+)$/m.exec(text)?.[1] ?? text.split('\n')[0],
    condition: /^ {8}if: (.+)$/m.exec(text)?.[1],
}));

it('gates orphan dry run on main CI and runs the CLI only through the public log after build', () => {
    expect(workflow.match(/^ {8}options: \[([^\n]+)\]$/m)?.[1]?.split(', ')).toContain('orphans-dry-run');
    const ci = steps.find(step => step.name === 'Require successful main CI');
    expect(ci?.condition?.split(' || ')).toContain(mode);
    const orphanSteps = steps.filter(step => step.condition === mode);
    expect(orphanSteps.map(step => step.name)).toEqual([setupName, runName]);
    expect(orphanSteps[0].text).toContain('        run: |\n          npm ci --prefix functions\n          npm --prefix functions run build\n');
    expect(orphanSteps[1].text).toContain(`        run: ${command}\n`);
    expect(workflow.match(/functions\/scripts\/orphan-cleanup\.cjs\b/g)).toHaveLength(1);
    expect(workflow).not.toMatch(/\bupload-artifact\b/);
    for (const step of [ci, ...orphanSteps]) {
        expect(step?.text).not.toMatch(/\$\{\{\s*inputs\.(?!(?:mode|targets)\b)/);
    }
});

it('excludes orphan dry run from confirmation, export, baseline and every deployment step', () => {
    expect(steps.find(step => step.name === runName)?.condition).toBe(mode);
    const shared = [
        'Refuse a run off main', 'Require successful main CI', 'Authenticate', 'Sign gcloud in with the same key',
        'Remove credentials', 'run: npm install -g firebase-tools@15',
    ];
    for (const step of steps) {
        if (shared.includes(step.name) || /^uses: (?:actions\/(?:checkout|setup-node)|google-github-actions\/setup-gcloud)@/.test(step.name)) continue;
        if (step.name === setupName || step.name === runName) {
            expect(step.condition, step.name).toBe(mode);
            continue;
        }
        expect(step.condition, step.name).toMatch(/^inputs\.mode == '[\w-]+'(?: && \(inputs\.targets == '[\w-]+'(?: \|\| inputs\.targets == '[\w-]+')*\)|(?: \|\| inputs\.mode == '[\w-]+')*)$/);
        expect(step.condition, step.name).not.toContain(mode);
    }
});

it('keeps both orphan cleanup modules free of mutation calls', () => {
    const cli = 'functions/scripts/orphan-cleanup.cjs';
    expect(existsSync(new URL(`../../../${cli}`, import.meta.url)), 'the orphan dry-run CLI exists').toBe(true);
    for (const file of [cli, 'functions/src/orphanCleanup.ts']) {
        expect(read(file), file).not.toMatch(/\b(?:delete|deleteFiles|wipe|recursiveDelete)\s*\(/);
    }
});
