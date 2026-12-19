import { test, expect, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// BL-O218: copied from the coordinator's J8 reproduction. Emulator only.
// Prepared for the coordinator; do not run in the fixer job.
const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const month = `${previous.getFullYear()}-${pad(previous.getMonth() + 1)}`;
const row = (id: string, amount: number, category: string, type = 'expense') =>
    ({ id, description: id, amount, category, type, date: `${month}-02`, isRecurring: false });

async function toHealth(page: Page) {
    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: /Close Month|Prepare Month End|Resume Month End/ }).click({ timeout: 20000 });
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
        await page.getByRole('button', { name, exact: false }).click();
    }
}

test('[O218] the server refuses a write into a closed month', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j8-o218');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Cash', type: 'checking', balance: 500 });
    await data.set('budgets/food', { id: 'food', month, category: 'Food', limit: 500, spent: 0 });
    await page.waitForTimeout(2000);
    await toHealth(page);
    await page.getByRole('button', { name: /Rollover Surplus/ }).click();
    await page.getByRole('button', { name: /Next: Prepare Budgets/ }).click();
    await page.getByRole('button', { name: /Create & Review/ }).click();
    await page.getByRole('button', { name: /Confirm & Close Month/ }).click();
    await expect.poll(async () => (await data.get(`monthlyClosures/${month}`))?.status, { timeout: 15000 }).toBe('finalized');

    // A write queued offline reaches the server like this: as the person, with no screen check.
    const app = await page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        return { token: await auth.currentUser.getIdToken(), uid: auth.currentUser.uid };
    });
    const url = `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}/v1/projects/demo-purple-planning/databases/(default)/documents/users/${app.uid}/transactions/late`;
    const late = row('late', 50, 'Food');
    const fields: Record<string, unknown> = {
        id: { stringValue: 'late' }, description: { stringValue: 'Queued offline' }, amount: { doubleValue: late.amount },
        category: { stringValue: 'Food' }, type: { stringValue: 'expense' }, date: { stringValue: late.date },
        isRecurring: { booleanValue: false }, sourceAccountId: { stringValue: 'cash' },
    };
    const response = await request.patch(url, { headers: { Authorization: `Bearer ${app.token}` }, data: { fields } });
    await page.waitForTimeout(6000);
    const cash = (await data.get('accounts/cash'))?.balance;
    console.log(`O218 server status=${response.status()} cash=${cash}`);
    expect(response.status()).toBe(403);
    expect((await response.json()).error.status).toBe('PERMISSION_DENIED');
    expect(await data.get('transactions/late')).toBeNull();
    expect(cash).toBe(500);
    await page.reload();
    await expect.poll(async () => (await data.get('accounts/cash'))?.balance).toBe(500);
    await page.screenshot({ path: 'audit_evidence/BL-O218/server-refused.png', fullPage: true });
});
