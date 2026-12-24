import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Dialog, type Page, type Response } from '@playwright/test';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'vite';
import { signUp } from './helpers/bnpl';
import { createEmulatorAccount, financeEmulator } from './helpers/finance-emulator';

const preferencesPath = 'settings/preferences';
const checkingPath = 'accounts/settings-checking';
const preferences = {
    userName: 'Saved name before erase',
    onboardingCompleted: true,
    budgetStrategy: 'envelope',
    currency: 'GBP',
    emailNotifications: true,
    theme: 'light',
    microSavings: { isActive: true, maxDaily: 13, buffer: 220, targetGoalId: 'settings-goal' },
    payoffPlan: { strategy: 'avalanche', extraPayment: 73, oneTimePayment: 26 },
};
const checking = { id: 'settings-checking', name: 'Settings checking', type: 'checking', balance: 1234.56 };
const darkClass = /(?:^|\s)dark(?:\s|$)/;
type FinanceData = Awaited<ReturnType<typeof financeEmulator>>;

async function settleWrites(page: Page) {
    await page.evaluate(async () => {
        const appModule = '/src/config/firebase.ts';
        const firestoreModule = performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/firebase_firestore.js'))?.name;
        if (!firestoreModule) throw new Error('The browser has not loaded the app Firestore module');
        const { db } = await import(/* @vite-ignore */ appModule);
        const { waitForPendingWrites }: typeof import('firebase/firestore') =
            await import(/* @vite-ignore */ firestoreModule);
        await waitForPendingWrites(db);
    });
}

async function identity(page: Page) {
    return page.evaluate(async () => {
        const appModule = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ appModule);
        await auth.authStateReady();
        return { uid: auth.currentUser?.uid ?? null, email: auth.currentUser?.email ?? null, displayName: auth.currentUser?.displayName ?? null };
    });
}

async function expectUid(page: Page, uid: string | null) {
    await expect.poll(async () => (await identity(page)).uid).toBe(uid);
}

async function lookupAuth(request: APIRequestContext, uid: string) {
    const url = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/demo-purple-planning/accounts:lookup';
    const response = await request.post(url, {
        maxRedirects: 0,
        headers: { Authorization: 'Bearer owner' },
        data: { localId: [uid] },
    });
    expect(response.ok(), 'Auth emulator admin lookup must succeed').toBe(true);
    const { users = [] }: { users?: { localId: string }[] } = await response.json();
    return users.map(user => user.localId);
}

async function verifyStored(data: FinanceData) {
    expect(await data.get(preferencesPath)).toEqual(preferences);
    expect(await data.get(checkingPath)).toEqual(checking);
}

async function seed(page: Page, request: APIRequestContext) {
    const data = await financeEmulator(page, request);
    await settleWrites(page);
    await data.set(preferencesPath, preferences);
    await data.set(checkingPath, checking);
    await settleWrites(page);
    await verifyStored(data);
    return data;
}

async function signedInFixture(page: Page, request: APIRequestContext) {
    await signUp(page, 'settings-controls');
    const { email, displayName } = await identity(page);
    expect(displayName).toBeNull();
    expect(email).toMatch(/^settings-controls-\d+@example\.com$/);
    return { email: email!, data: await seed(page, request) };
}

async function readySettings(page: Page, email: string, theme: 'light' | 'dark' = 'light') {
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    const profile = page.getByRole('heading', { name: 'Profile', exact: true }).locator('..');
    await expect(profile.getByText(email, { exact: true })).toBeVisible();
    if (theme === 'light') {
        await expect(page.getByRole('button', { name: 'Dark Mode', exact: true })).toBeVisible();
        await expect(page.locator('html')).not.toHaveClass(darkClass);
    } else {
        await expect(page.getByRole('button', { name: 'Light Mode', exact: true })).toBeVisible();
        await expect(page.locator('html')).toHaveClass(darkClass);
    }
    return profile;
}

test('R1 Settings omits the Currency row and its selector', async ({ page, request }) => {
    const { email } = await signedInFixture(page, request);
    await page.goto('/#/settings');
    await readySettings(page, email);

    const main = page.locator('main');
    const select = main.locator('select:has(option[value="USD"]):has(option[value="EUR"]):has(option[value="GBP"])');
    const values = await select.evaluateAll(elements => elements.map(element => (element as HTMLSelectElement).value));
    console.log('R1 ready Settings currency select values', JSON.stringify(values));
    expect.soft(await main.getByRole('heading', { name: 'Currency', exact: true }).count(), 'Currency heading').toBe(0);
    expect.soft(await main.getByText('Display currency for all amounts', { exact: true }).count(), 'Currency claim').toBe(0);
    expect.soft(values.length, 'currency selectors with USD, EUR and GBP options').toBe(0);
    expect(await main.getByRole('heading', { name: 'Preferences', exact: true }).count(), 'Preferences heading').toBe(0);
});

test('R2 Settings omits the Email Notifications row and its checkbox', async ({ page, request }) => {
    const { email } = await signedInFixture(page, request);
    await page.goto('/#/settings');
    await readySettings(page, email);

    const main = page.locator('main');
    const checkbox = main.locator('label > input[type="checkbox"].sr-only.peer');
    const checked = await checkbox.evaluateAll(elements => elements.map(element => (element as HTMLInputElement).checked));
    console.log('R2 ready Settings notification checkbox values', JSON.stringify(checked));
    expect.soft(await main.getByRole('heading', { name: 'Email Notifications', exact: true }).count(), 'Email Notifications heading').toBe(0);
    expect.soft(await main.getByText('Weekly summaries and alerts', { exact: true }).count(), 'Email Notifications claim').toBe(0);
    expect(checked.length, 'email checkboxes, including visually hidden inputs').toBe(0);
});

test('R3 Profile displays the email fallback with no Edit button', async ({ page, request }) => {
    const { email } = await signedInFixture(page, request);
    await page.goto('/#/settings');
    const profile = await readySettings(page, email);
    await expect(profile.getByRole('heading', { name: email.split('@')[0], exact: true })).toBeVisible();

    const edits = await profile.getByRole('button', { name: 'Edit', exact: true }).count();
    console.log('R3 ready Settings Profile Edit button count', edits);
    expect(edits, 'Profile Edit buttons').toBe(0);
});

test('G1 opening and reloading Settings preserves the whole saved documents and profile', async ({ page, request }, testInfo) => {
    const { email, data } = await signedInFixture(page, request);
    await page.goto('/#/settings');

    for (const stage of ['open', 'reload']) {
        if (stage === 'reload') await page.reload();
        const profile = await readySettings(page, email);
        await expect(profile.getByRole('heading', { name: email.split('@')[0], exact: true })).toBeVisible();
        await expect(profile.getByText('S', { exact: true })).toBeVisible();
        await settleWrites(page);
        await verifyStored(data);
    }
    await page.screenshot({ path: testInfo.outputPath('settings-profile.png') });
});

test('G2 a deliberate sidebar theme save persists and reapplies after reload', async ({ page, request }) => {
    const { email, data } = await signedInFixture(page, request);
    await page.goto('/#/settings');
    await readySettings(page, email);
    await page.getByRole('button', { name: 'Dark Mode', exact: true }).click();
    await readySettings(page, email, 'dark');
    await settleWrites(page);
    expect(await data.get(preferencesPath)).toEqual({ ...preferences, theme: 'dark' });
    await page.reload();
    await readySettings(page, email, 'dark');
});

test('R5 Clear All Data points at the Delete button where it is', async ({ page, request }) => {
    const { email } = await signedInFixture(page, request);
    await page.goto('/#/settings');
    await readySettings(page, email);
    const hint = page.getByText('use “Delete my account” above');
    await expect(hint).toBeVisible();
    const remove = await page.getByRole('button', { name: 'Delete my account', exact: true }).boundingBox();
    expect(remove!.y).toBeLessThan((await hint.boundingBox())!.y);
});

async function clearWithPrompts(page: Page, answers: readonly boolean[]) {
    const prompts: { type: string; message: string }[] = [];
    const onDialog = async (dialog: Dialog) => {
        const accept = answers[prompts.length] === true;
        prompts.push({ type: dialog.type(), message: dialog.message() });
        if (accept) await dialog.accept();
        else await dialog.dismiss();
    };
    page.on('dialog', onDialog);
    try {
        await page.getByRole('button', { name: 'Clear All Data & Reset' }).click();
    } finally {
        page.off('dialog', onDialog);
    }
    expect(prompts.map(prompt => prompt.type)).toEqual(answers.map(() => 'confirm'));
    expect(prompts[0].message).toContain('DELETE ALL DATA?');
    if (answers.length === 2) expect(prompts[1].message).toBe('Are you ABSOLUTELY SURE? This is your last chance!');
}

async function startDelete(page: Page) {
    await page.getByRole('button', { name: 'Delete my account', exact: true }).click();
    await expect(page.getByText('Type DELETE to confirm:', { exact: true })).toBeVisible();
    const submit = page.getByRole('button', { name: 'Permanently delete', exact: true });
    await expect(submit).toBeDisabled();
    return submit;
}

async function verifyPreserved(page: Page, email: string, data: FinanceData) {
    await readySettings(page, email);
    await expectUid(page, data.uid);
    await settleWrites(page);
    await verifyStored(data);
}

for (const [label, answers] of [['first', [false]], ['second', [true, false]]] as const) {
    test(`G3 dismissing the ${label} Clear confirmation preserves both documents and sign-in`, async ({ page, request }) => {
        const { email, data } = await signedInFixture(page, request);
        await page.goto('/#/settings');
        await readySettings(page, email);

        await clearWithPrompts(page, answers);
        await expect(page.getByRole('button', { name: 'Clear All Data & Reset' })).toBeEnabled();
        await verifyPreserved(page, email, data);
        await page.reload();
        await verifyPreserved(page, email, data);
    });
}

test('G3 cancelling Delete closes its confirmation and preserves both documents and sign-in', async ({ page, request }) => {
    const { email, data } = await signedInFixture(page, request);
    await page.goto('/#/settings');
    await readySettings(page, email);

    const submit = await startDelete(page);
    await page.getByRole('heading', { name: 'Danger Zone', exact: true }).locator('..')
        .getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(submit).toHaveCount(0);
    await expect(page.getByPlaceholder('DELETE', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete my account', exact: true })).toBeEnabled();
    await verifyPreserved(page, email, data);
    await page.reload();
    await verifyPreserved(page, email, data);
});

function waitForCallable(page: Page, name: string) {
    return page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === 'http://localhost:5001'
            && url.pathname === `/demo-purple-planning/us-west3/${name}`
            && response.request().method() === 'POST';
    });
}

async function expectCallableSuccess(response: Response) {
    expect(response.ok()).toBe(true);
    expect(await response.json()).toEqual({ result: { ok: true } });
}

async function verifyErased(data: FinanceData, tabs: Page[], stage: string) {
    await Promise.all(tabs.map(settleWrites));
    const [settings, account] = await Promise.all([data.get(preferencesPath), data.get(checkingPath)]);
    console.log(stage, JSON.stringify({ [preferencesPath]: settings, [checkingPath]: account }));
    expect.soft(settings, `${stage}: settings/preferences at the original UID`).toBeNull();
    expect.soft(account, `${stage}: accounts/settings-checking at the original UID`).toBeNull();
}

async function readyBoth(tabs: Page[], url: string, email: string, data: FinanceData) {
    for (const tab of tabs) {
        await tab.goto(url);
        await readySettings(tab, email);
        await expectUid(tab, data.uid);
        await settleWrites(tab);
    }
    await verifyStored(data);
}

test('R7 Clear retains both signed-in tabs, opens onboarding and keeps both documents erased', async ({ page, context, request }, testInfo) => {
    // The shared dev server keeps its onboarding bypass. Only this test needs
    // a second loopback Vite instance and its own optimization cache.
    const emulatorEnv = {
        VITE_SKIP_ONBOARDING: 'false', VITE_USE_EMULATORS: 'true',
        VITE_FIREBASE_PROJECT_ID: 'demo-purple-planning', VITE_FIREBASE_API_KEY: 'fake-emulator-key',
        VITE_FIREBASE_AUTH_DOMAIN: 'demo-purple-planning.firebaseapp.com',
        VITE_FIREBASE_STORAGE_BUCKET: 'demo-purple-planning.appspot.com',
        VITE_FIREBASE_MESSAGING_SENDER_ID: '123', VITE_FIREBASE_APP_ID: '1:123:web:test',
        VITE_APPCHECK_SITE_KEY: '',
    };
    const server = await createServer({
        root: fileURLToPath(new URL('..', import.meta.url)),
        configFile: false,
        envFile: false,
        mode: 'emulator',
        plugins: [react(), tailwindcss()],
        resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
        define: Object.fromEntries(Object.entries(emulatorEnv).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
        cacheDir: testInfo.outputPath('vite-cache'),
        server: { host: '127.0.0.1', port: 3014, strictPort: true },
    });
    try {
        await server.listen();
        const url = 'http://127.0.0.1:3014';
        const email = `settings-clear-${Date.now()}@example.com`;
        const password = 'settings-clear-emulator-fixture';
        await page.goto(url);
        await createEmulatorAccount(page, email, password);
        await page.getByPlaceholder('name@example.com').fill(email);
        await page.locator('input[type="password"]').fill(password);
        await page.locator('button[type="submit"]').click();
        await expect(page.getByRole('heading', { name: "Let's get to know you", exact: true })).toBeVisible();
        const data = await seed(page, request);
        expect(await lookupAuth(request, data.uid)).toEqual([data.uid]);

        const tabs = [page, await context.newPage()];
        await readyBoth(tabs, `${url}/#/settings`, email, data);
        const response = waitForCallable(page, 'clearMyData');
        await clearWithPrompts(page, [true, true]);
        await expectCallableSuccess(await response);
        await expect(page.getByText(/All data deleted\. Your account is still here/)).toBeVisible();

        for (const stage of ['R7 after clear', 'R7 after reload']) {
            if (stage.endsWith('reload')) await Promise.all(tabs.map(tab => tab.reload()));
            for (const tab of tabs) {
                await expect(tab).toHaveURL(/#\/onboarding$/);
                await expect(tab.getByRole('heading', { name: "Let's get to know you", exact: true })).toBeVisible();
                await expectUid(tab, data.uid);
            }
            expect(await lookupAuth(request, data.uid)).toEqual([data.uid]);
            await verifyErased(data, tabs, stage);
        }
    } finally {
        await server.close();
    }
});

test('R8 Delete removes Auth, signs out both tabs and keeps both documents erased', async ({ page, context, request }) => {
    const { email, data } = await signedInFixture(page, request);
    const tabs = [page, await context.newPage()];
    await readyBoth(tabs, '/#/settings', email, data);
    expect(await lookupAuth(request, data.uid)).toEqual([data.uid]);

    const submit = await startDelete(page);
    await page.getByPlaceholder('DELETE', { exact: true }).fill('DELETE');
    await expect(submit).toBeEnabled();
    const response = waitForCallable(page, 'deleteMyAccount');
    await submit.click();
    await expectCallableSuccess(await response);
    await expect(page.getByText('Your account and all data have been deleted.', { exact: true })).toBeVisible();

    for (const stage of ['R8 after delete', 'R8 after reload']) {
        if (stage.endsWith('reload')) await Promise.all(tabs.map(tab => tab.reload()));
        for (const tab of tabs) {
            await expect(tab.getByRole('heading', { name: 'Welcome Back', exact: true })).toBeVisible();
            await expectUid(tab, null);
        }
        expect(await lookupAuth(request, data.uid)).toEqual([]);
        await verifyErased(data, tabs, stage);
    }
});
