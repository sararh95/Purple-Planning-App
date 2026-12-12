import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guards BL-O140, bug hunt card E1: a manual emulator session must use the
 * same project as the emulators, or money never moves.
 *
 * `npm run dev:emulator` loads `.env.emulator`, which named `purple-planning`.
 * `npm run emulators` passed no `--project` and the repo has no `.firebaserc`,
 * so firebase-tools started as `demo-no-project`. The Firestore emulator
 * accepts writes for any project, but triggers only run for the emulators' own
 * project, so no balance ever moved and a hunt would report false bugs.
 *
 * The fix is the demo project Playwright already uses. A `demo-` project keeps
 * firebase-tools offline. `--project purple-planning` is the tempting wrong
 * fix: on a logged-in PC it lets the emulators reach the real project.
 */

const root = join(__dirname, '..', '..', '..');
const DEMO = 'demo-purple-planning';

const emulatorEnv = (): Record<string, string> => Object.fromEntries(
    readFileSync(join(root, '.env.emulator'), 'utf8').split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#') && line.includes('='))
        .map(line => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim()])
);

/** The Firebase values Playwright hands `npm run dev:emulator`, read from its config. */
const playwrightEnv = (): Record<string, string> => Object.fromEntries(
    [...readFileSync(join(root, 'playwright.config.ts'), 'utf8').matchAll(/(VITE_FIREBASE_[A-Z_]+):\s*'([^']*)'/g)]
        .map(match => [match[1], match[2]])
);

const scripts: Record<string, string> = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;

describe('manual emulator setup uses the demo project (E1, BL-O140)', () => {
    it('.env.emulator points the app at the demo project', () => {
        const env = emulatorEnv();
        expect(env.VITE_USE_EMULATORS).toBe('true');
        expect(env.VITE_FIREBASE_PROJECT_ID).toBe(DEMO);
        expect(env.VITE_FIREBASE_AUTH_DOMAIN).toBe(`${DEMO}.firebaseapp.com`);
        expect(env.VITE_FIREBASE_STORAGE_BUCKET?.startsWith(`${DEMO}.`)).toBe(true);
    });

    it('.env.emulator uses the same Firebase values as the Playwright run', () => {
        const fromPlaywright = playwrightEnv();
        expect(Object.keys(fromPlaywright).sort()).toEqual([
            'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_APP_ID', 'VITE_FIREBASE_AUTH_DOMAIN',
            'VITE_FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_STORAGE_BUCKET'
        ]);
        const env = emulatorEnv();
        for (const [key, value] of Object.entries(fromPlaywright)) expect(env[key], key).toBe(value);
    });

    it('every script that starts or exports emulators passes --project demo-purple-planning', () => {
        const emulatorScripts = Object.entries(scripts).filter(([, command]) => command.includes('firebase emulators:'));
        expect(emulatorScripts.map(([name]) => name)).toEqual(expect.arrayContaining(['emulators', 'emulators:export', 'emulators:import']));
        for (const [name, command] of emulatorScripts) {
            expect(command, name).toMatch(/--project demo-purple-planning(\s|"|$)/);
            expect(command, name).not.toMatch(/--project (?!demo-)/);
        }
    });
});
