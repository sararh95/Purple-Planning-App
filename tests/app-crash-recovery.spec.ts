import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

declare global {
    interface Window {
        crashRecoveryMarker?: string;
        crashRecoverySidebar?: Element;
    }
}

const incomeModule = '/src/pages/Income.tsx';
const dashboardModule = '/src/pages/Dashboard.tsx';
const legalModule = '/src/pages/Legal.tsx';
const incomeError = 'Synthetic income render failure for crash recovery';
const privacyError = 'Synthetic privacy render failure for crash recovery';
const pageExplanation = "This page couldn't open.";
const errorHeading = (page: Page) => page.getByRole('heading', { name: 'Something went wrong', exact: true });
const desktopSidebar = (page: Page) => page.locator('aside:visible');
const menuItem = (page: Page, name: string) => desktopSidebar(page).getByText(name, { exact: true });
const manageAccounts = (page: Page) => page.getByRole('button', { name: 'Manage Accounts', exact: true });
const reloadPage = (page: Page) => page.getByRole('button', { name: 'Reload Page', exact: true });

const moduleRequest = (pathname: string) => (url: URL) => url.pathname === pathname;

async function interceptRenderFailure(page: Page, pathname: string, moduleSource: string) {
    const matcher = moduleRequest(pathname);
    const intercepted: string[] = [];
    await page.route(matcher, async route => {
        intercepted.push(new URL(route.request().url()).pathname);
        await route.fulfill({ contentType: 'application/javascript', body: moduleSource });
    });
    return { matcher, intercepted };
}

function interceptIncome(page: Page) {
    return interceptRenderFailure(page, incomeModule,
        `export default function CrashRecoveryIncomeFixture() { throw new Error(${JSON.stringify(incomeError)}); }`);
}

async function expectFault(page: Page, intercepted: string[], pathname: string, timeout?: number) {
    await expect(errorHeading(page)).toBeVisible({ timeout });
    expect(intercepted).toContain(pathname);
}

async function expectHash(page: Page, hash: string) {
    await expect(page).toHaveURL(url => url.hash === hash);
}

async function liveUid(page: Page) {
    return page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        await auth.authStateReady();
        return auth.currentUser?.uid ?? null;
    });
}

async function markDocument(page: Page) {
    const marker = randomUUID();
    await page.evaluate(value => { window.crashRecoveryMarker = value; }, marker);
    return marker;
}

async function expectSameDocument(page: Page, marker: string) {
    expect(await page.evaluate(() => window.crashRecoveryMarker)).toBe(marker);
}

async function openCheckingAccount(page: Page, name: string) {
    await manageAccounts(page).click();
    const dialog = page.getByRole('dialog', { name: 'Manage Accounts' });
    const account = dialog.getByText(name, { exact: true });
    await expect(account).toBeVisible();
    const row = account.locator('../../..');
    await expect(row.getByText('$1,000', { exact: true })).toBeVisible();
    return dialog;
}

async function seedCheckingAccount(page: Page, request: APIRequestContext) {
    await signUp(page, 'crash-account');
    const data = await financeEmulator(page, request);
    const id = randomUUID();
    const path = `accounts/${id}`;
    const account = { id, name: `Crash recovery checking ${id}`, type: 'checking', balance: 1000 };
    await data.set(path, account);
    const dialog = await openCheckingAccount(page, account.name);
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expect(dialog).toBeHidden();
    const saved = await data.get(path);
    expect(saved).toEqual(account);
    const uid = await liveUid(page);
    expect(uid).toBe(data.uid);
    return { data, path, account, saved, uid };
}

async function expectSameSidebar(page: Page) {
    expect(await desktopSidebar(page).isVisible(), 'The desktop menu stays visible').toBe(true);
    expect(await desktopSidebar(page).evaluate(aside =>
        aside.isConnected && aside === window.crashRecoverySidebar,
    ), 'The same desktop sidebar stays attached').toBe(true);
}

async function expectPlainError(page: Page, errorText: string, component: string, explanation: string) {
    const text = await page.locator('body').textContent();
    expect(text).not.toContain(errorText);
    expect(text).not.toContain('Stack Trace:');
    expect(text).not.toContain(component);
    await expect(page.getByText(explanation, { exact: true })).toBeVisible();
}

test('R1 Income render failure preserves the desktop sidebar, document, session and checking account', async ({ page, request }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const { data, path, account, saved, uid } = await seedCheckingAccount(page, request);
    const marker = await markDocument(page);
    await desktopSidebar(page).evaluate(aside => { window.crashRecoverySidebar = aside; });
    const { intercepted } = await interceptIncome(page);

    await menuItem(page, 'Income').click();
    await expectFault(page, intercepted, incomeModule, 30_000);
    await expectHash(page, '#/income');
    await expectSameSidebar(page);
    await expect(page.getByText(pageExplanation, { exact: true })).toBeVisible();
    const recover = page.getByRole('link', { name: 'Go to Dashboard', exact: true });
    await expect(recover).toHaveAttribute('href', '#/dashboard');
    await expect(reloadPage(page)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('page-failure.png') });

    await recover.click();
    await expectHash(page, '#/dashboard');
    await expect(manageAccounts(page)).toBeVisible();
    await expect(errorHeading(page)).toBeHidden();
    await expectSameSidebar(page);
    await openCheckingAccount(page, account.name);
    expect(await liveUid(page)).toBe(uid);
    expect(await data.get(path)).toEqual(saved);
    await expectSameDocument(page, marker);
});

for (const hash of ['#/dashboard', '#/dashboard/', '#/Dashboard']) {
    test(`R2 Dashboard import failure at ${hash} recovers through links and history`, async ({ page }) => {
        await signUp(page, 'crash-dashboard');
        await expect(manageAccounts(page)).toBeVisible();
        const intercepted: string[] = [];
        await page.route(moduleRequest(dashboardModule), async route => {
            intercepted.push(new URL(route.request().url()).pathname);
            await route.abort('failed');
        });
        await page.evaluate(target => window.history.replaceState(window.history.state, '', target), hash);
        await page.reload();
        await expectFault(page, intercepted, dashboardModule);
        const marker = await markDocument(page);

        await expectHash(page, hash);
        const recover = page.getByRole('link', { name: /^Go to (Dashboard|Income)$/ });
        expect(await recover.evaluateAll(links => links.map(link => link.getAttribute('href'))),
            'Dashboard offers a recovery link to Income',
        ).toEqual(['#/income']);
        await expect(recover).toHaveText('Go to Income');
        await expect(page.getByText(pageExplanation, { exact: true })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Go to Dashboard', exact: true })).toHaveCount(0);

        const expectIncome = async () => {
            await expectHash(page, '#/income');
            await expect(page.getByRole('heading', { name: 'Income Management', exact: true })).toBeVisible();
            await expect(errorHeading(page)).toBeHidden();
            await expectSameDocument(page, marker);
        };
        const expectFailedDashboard = async () => {
            await expectHash(page, hash);
            await expect(errorHeading(page)).toBeVisible();
            await expect(page.getByText(pageExplanation, { exact: true })).toBeVisible();
            await expect(menuItem(page, 'Expenses')).toBeVisible();
            await expectSameDocument(page, marker);
        };

        await recover.click();
        await expectIncome();
        await page.goBack();
        await expectFailedDashboard();
        await page.goForward();
        await expectIncome();
        await page.goBack();
        await expectFailedDashboard();
        await menuItem(page, 'Expenses').click();
        await expectHash(page, '#/expenses');
        await expect(page.getByRole('heading', { name: 'Expenses & Debt Management', exact: true })).toBeVisible();
        await expect(errorHeading(page)).toBeHidden();
        await expectSameDocument(page, marker);
    });
}

test('R4 a page file that failed to download opens after Refresh', async ({ page }) => {
    await signUp(page, 'crash-stale-page');
    await expect(manageAccounts(page)).toBeVisible();
    const uid = await liveUid(page);
    const matcher = moduleRequest(incomeModule);
    const intercepted: string[] = [];
    await page.route(matcher, async route => {
        intercepted.push(new URL(route.request().url()).pathname);
        await route.abort('failed');
    });
    await menuItem(page, 'Income').click();
    await expectFault(page, intercepted, incomeModule);
    await page.unroute(matcher);
    await markDocument(page);

    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Income Management', exact: true })).toBeVisible();
    await expectHash(page, '#/income');
    expect(await page.evaluate(() => window.crashRecoveryMarker)).toBeUndefined();
    expect(await liveUid(page)).toBe(uid);
});

test('R3 Income page failure shows plain copy and hides error details', async ({ page }) => {
    await signUp(page, 'crash-income-copy');
    const { intercepted } = await interceptIncome(page);
    await menuItem(page, 'Income').click();

    await expectFault(page, intercepted, incomeModule);
    await expectPlainError(page, incomeError, 'CrashRecoveryIncomeFixture', pageExplanation);
});

test('R3 signed-out Privacy failure hides error details and Reload Page opens Privacy at the same URL', async ({ page }, testInfo) => {
    const { matcher, intercepted } = await interceptRenderFailure(page, legalModule,
        `function CrashRecoveryPrivacyFixture() { throw new Error(${JSON.stringify(privacyError)}); }
        export { CrashRecoveryPrivacyFixture as PrivacyPolicy };`);
    await page.goto('/#/privacy');
    await expectFault(page, intercepted, legalModule);
    await expectPlainError(page, privacyError, 'CrashRecoveryPrivacyFixture', 'Reload to try opening the app again.');
    expect(await liveUid(page)).toBeNull();
    const failedUrl = page.url();
    const marker = await markDocument(page);
    await expectSameDocument(page, marker);
    await expect(reloadPage(page)).toBeVisible();
    await expect(reloadPage(page)).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('whole-app-failure.png') });

    await page.unroute(matcher);
    await reloadPage(page).click();
    await expect(page.getByRole('heading', { name: 'Privacy Policy', exact: true })).toBeVisible();
    await expect(page).toHaveURL(failedUrl);
    expect(await page.evaluate(() => window.crashRecoveryMarker)).toBeUndefined();
    expect(await liveUid(page)).toBeNull();
});

test('G1 Income renders after its pending import resolves without showing an error', async ({ page }) => {
    await signUp(page, 'crash-loading');
    await expect(manageAccounts(page)).toBeVisible();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const matcher = moduleRequest(incomeModule);
    const requested = page.waitForRequest(request => matcher(new URL(request.url())));
    await page.route(matcher, async route => {
        await hold;
        await route.continue();
    });
    try {
        await menuItem(page, 'Income').click();
        expect(new URL((await requested).url()).pathname).toBe(incomeModule);
        await expect(errorHeading(page)).toHaveCount(0);
    } finally {
        release();
    }
    await expect(page.getByRole('heading', { name: 'Income Management', exact: true })).toBeVisible();
});

test('G2 a render failure leaves saved checking fields and the live auth UID intact', async ({ page, request }) => {
    const { data, path, saved, uid } = await seedCheckingAccount(page, request);
    const { matcher, intercepted } = await interceptIncome(page);
    await menuItem(page, 'Income').click();
    await expectFault(page, intercepted, incomeModule);
    await expectHash(page, '#/income');
    expect(await liveUid(page)).toBe(uid);
    expect(await data.get(path)).toEqual(saved);

    await page.unroute(matcher);
    await page.reload();
    await expectHash(page, '#/income');
    await expect(page.getByRole('heading', { name: 'Income Management', exact: true })).toBeVisible();
    expect(await liveUid(page)).toBe(uid);
    expect(await data.get(path)).toEqual(saved);
});

test('G3 signed-out Income requires sign-in and Privacy remains public', async ({ page }) => {
    await page.goto('/#/income');
    await expect(page.getByRole('heading', { name: 'Welcome Back', exact: true })).toBeVisible();
    await expect(page.locator('form').getByRole('button', { name: 'Log In', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Income Management', exact: true })).toHaveCount(0);
    await expect(desktopSidebar(page)).toHaveCount(0);

    await page.goto('/#/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy Policy', exact: true })).toBeVisible();
    expect(await liveUid(page)).toBeNull();
});
