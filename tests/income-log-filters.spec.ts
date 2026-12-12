import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// BL-O231. Synthetic emulator data. The Income log's time and type filters must open,
// so a person can see last month's or all of their income.
const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const earlier = new Date(now.getFullYear(), now.getMonth() - 2, 10);
const older = `${earlier.getFullYear()}-${pad(earlier.getMonth() + 1)}-10`;

test('the Income log filters open and show older income', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'income-filters');
    const data = await financeEmulator(page, request);
    await data.set('transactions/now', { id: 'now', type: 'income', amount: 100, category: 'Salary', description: 'This month pay', date: `${month}-02`, isRecurring: false });
    await data.set('transactions/old', { id: 'old', type: 'income', amount: 200, category: 'Gift', description: 'Older gift', date: older, isRecurring: false });
    await page.goto('/#/income');
    await page.reload();
    await expect(page.getByText('This month pay').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Older gift')).toHaveCount(0);

    await page.getByRole('button', { name: 'This Month', exact: true }).click();
    await page.getByRole('button', { name: 'All Time', exact: true }).click({ timeout: 5000 });
    await expect(page.getByText('Older gift').first()).toBeVisible();

    await page.getByRole('button', { name: 'All Types', exact: true }).click();
    await page.getByRole('button', { name: 'Gift', exact: true }).click({ timeout: 5000 });
    await expect(page.getByText('Older gift').first()).toBeVisible();
    await expect(page.getByText('This month pay')).toHaveCount(0);
});
