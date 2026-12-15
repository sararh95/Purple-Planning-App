import { randomUUID } from 'node:crypto';
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { createEmulatorAccount } from './helpers/finance-emulator';

const project = 'demo-purple-planning';
const auth = `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${project}`;
const firestore = `http://127.0.0.1:8080/v1/projects/${project}/databases/(default)/documents`;
const owner = { Authorization: 'Bearer owner' };
const password = 'invite-test-password-123';
const refusal = 'Sign-up is by invitation only.';

const newEmail = () => `invite-test-${randomUUID()}@example.com`;

async function seedInvite(request: APIRequestContext, email: string) {
    const response = await request.patch(`${firestore}/_signupAllow/${encodeURIComponent(email)}`, {
        maxRedirects: 0,
        headers: owner,
        data: { fields: { active: { booleanValue: true } } },
    });
    expect(response.ok(), 'The fixture email must be listed').toBe(true);
}

async function expectNoAuthUser(request: APIRequestContext, email: string) {
    const response = await request.post(`${auth}/accounts:lookup`, {
        maxRedirects: 0,
        headers: owner,
        data: { email: [email] },
    });
    expect(response.ok(), 'Auth emulator Admin lookup must succeed').toBe(true);
    expect((await response.json()).users ?? []).toEqual([]);
}

function waitForAuthResponse(page: Page, operation: string) {
    return page.waitForResponse(response => {
        const url = new URL(response.url());
        return ['127.0.0.1', 'localhost'].includes(url.hostname)
            && url.port === '9099'
            && url.pathname.endsWith(`/accounts:${operation}`)
            && response.request().method() === 'POST';
    });
}

for (const listed of [true, false]) {
    test(`password sign-up refuses ${listed ? 'a listed' : 'an unlisted'} email without creating an account`, async ({ page, request }) => {
        const email = newEmail();
        if (listed) await seedInvite(request, email);
        await page.goto('/');
        await page.getByRole('button', { name: 'Create Account', exact: true }).first().click();
        await page.getByPlaceholder('name@example.com').fill(email);
        await page.locator('input[type="password"]').fill(password);
        const response = waitForAuthResponse(page, 'signUp');
        await page.locator('button[type="submit"]').click();

        expect((await response).ok(), 'The Auth service must refuse the sign-up').toBe(false);
        await expect(page.getByText(refusal, { exact: true })).toBeVisible();
        await expectNoAuthUser(request, email);
    });
}

test('an existing password account still reaches the Dashboard without an invite', async ({ page }) => {
    const email = newEmail();
    await page.goto('/');
    await createEmulatorAccount(page, email, password);
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/#\/dashboard/);
});

for (const listed of [false, true]) {
    test(`Google sign-in ${listed ? 'allows a listed' : 'refuses an unlisted'} new account`, async ({ page, request }) => {
        const email = newEmail();
        if (listed) await seedInvite(request, email);
        const errors: Error[] = [];
        page.on('pageerror', error => errors.push(error));
        await page.goto('/');
        const popupOpened = page.waitForEvent('popup');
        await page.getByRole('button', { name: 'Continue with Google' }).click();
        const popup = await popupOpened;
        await popup.waitForURL(url => ['127.0.0.1', 'localhost'].includes(url.hostname)
            && url.port === '9099' && url.pathname === '/emulator/auth/handler');
        await popup.getByRole('button', { name: 'Add new account' }).click();
        await popup.locator('#email-input').fill(email);
        const response = waitForAuthResponse(page, 'signInWithIdp');
        await popup.getByRole('button', { name: /Sign in with Google/ }).click();

        expect((await response).ok(), 'Google account creation must follow the invite list').toBe(listed);
        if (listed) {
            await expect(page).toHaveURL(/#\/dashboard/);
        } else {
            await expect(page.getByText(refusal, { exact: true })).toBeVisible();
            await expectNoAuthUser(request, email);
        }
        expect(errors).toEqual([]);
    });
}
