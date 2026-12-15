import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import { createEmulatorAccount } from './helpers/finance-emulator';

const canary = 'A1_BROWSER_CANARY user@example.test 98765.43';
const endpoint = /^http:\/\/(localhost|127\.0\.0\.1):5001\/demo-purple-planning\/us-west3\/reportClientError$/;
const appCheckPart = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const mockAppCheck = `${appCheckPart({ alg: 'none', typ: 'JWT' })}.${appCheckPart({ sub: 'a1-browser-app' })}.mock`;

async function assertLocalApp(page: Page) {
    await page.goto('/');
    const app = await page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        return { host: location.hostname, project: auth.app.options.projectId, authHost: auth.emulatorConfig?.host };
    });
    expect(app.project).toBe('demo-purple-planning');
    expect(['localhost', '127.0.0.1']).toContain(app.host);
    expect(['localhost', '127.0.0.1']).toContain(app.authHost);
}

async function installBundleProbe(page: Page) {
    const entry = 'a1-browser-probe';
    const result = await build({
        configFile: false,
        envFile: false,
        logLevel: 'silent',
        plugins: [{
            name: entry,
            resolveId(id) { if (id === entry) return '\0' + entry; },
            load(id) {
                if (id === '\0' + entry) {
                    return 'globalThis.a1BundleError = message => new Error(message);';
                }
            },
        }],
        build: {
            write: false,
            rollupOptions: { input: entry, output: { entryFileNames: 'assets/a1_probe-[hash].js' } },
        },
    });
    const output = Array.isArray(result) ? result[0] : result;
    if (!('output' in output)) throw new Error('Vite did not emit the A1 probe bundle');
    const chunk = output.output.find(item => item.type === 'chunk');
    if (!chunk || chunk.type !== 'chunk') throw new Error('Vite did not emit the A1 probe entry');
    await page.route(`**/${chunk.fileName}`, route => route.fulfill({ contentType: 'application/javascript', body: chunk.code }));
    await page.addScriptTag({ url: `/${chunk.fileName}` });
    return chunk.fileName;
}

test('A1 sends exactly six safe fields for an uncaught error with a real Vite frame', async ({ page }) => {
    await assertLocalApp(page);
    const email = `a1-browser-${Date.now()}@example.test`;
    const password = 'a1-synthetic-fixture';
    await createEmulatorAccount(page, email, password);
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**/#/dashboard');
    const bundle = await installBundleProbe(page);
    await page.route('**/reportClientError', async route => {
        expect(route.request().url()).toMatch(endpoint);
        await route.continue({ headers: { ...route.request().headers(), 'X-Firebase-AppCheck': mockAppCheck } });
    });
    const pending = page.waitForResponse(response => endpoint.test(response.url()) && response.request().method() === 'POST');
    await page.evaluate(message => {
        const probe = globalThis as typeof globalThis & { a1BundleError: (value: string) => Error };
        const error = probe.a1BundleError(message);
        window.dispatchEvent(new ErrorEvent('error', { message, error }));
    }, canary);
    const response = await pending;
    const payload = response.request().postDataJSON();
    expect(response.status()).toBe(200);
    expect(Object.keys(payload.data).sort()).toEqual(['code', 'frames', 'name', 'route', 'source', 'version']);
    expect(JSON.stringify(payload)).not.toContain('A1_BROWSER_CANARY');
    expect(payload.data).toMatchObject({
        source: 'onerror', code: 'uncaught_error', route: '/dashboard',
        frames: [{ file: bundle, line: expect.any(Number), col: expect.any(Number) }],
    });
});

test('A1 sends zero requests for a signed-out error after the ten-second wait', async ({ page }) => {
    await assertLocalApp(page);
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
    let requests = 0;
    await page.route('**/reportClientError', async route => {
        requests++;
        await route.abort();
    });
    await page.clock.install();
    await page.evaluate(message => {
        window.dispatchEvent(new ErrorEvent('error', { message, error: new Error(message) }));
    }, canary);
    await page.clock.runFor(10_001);
    expect(requests).toBe(0);
});
