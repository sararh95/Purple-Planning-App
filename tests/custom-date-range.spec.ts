import { expect, test } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/** BL-O452. Custom on Income and Expenses asks for two dates and uses them.
 * Income 100 and 200 last month, 400 this month. Spending 10 and 20 last month, 40 this month.
 */
const pad = (value: number) => String(value).padStart(2, '0');
const month = (offset: number) => {
    const now = new Date(); const date = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
};
const shown = new Date().toLocaleString('en-US', { month: 'short', year: 'numeric' });

test('Custom names the month until two dates are picked, then shows only those days', async ({ page, request }) => {
    test.setTimeout(120_000); page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(page, 'custom-dates');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'QA Cash', type: 'checking', balance: 1000 });
    const rows = [['a', month(-1), '01', 1], ['b', month(-1), '15', 2], ['c', month(0), '01', 4]] as const;
    for (const [id, ym, day, size] of rows) {
        await data.set(`transactions/in-${id}`, { id: `in-${id}`, type: 'income', amount: size * 100, date: `${ym}-${day}`, category: 'Salary', description: `QA pay ${id}`, sourceAccountId: 'cash' });
        await data.set(`transactions/out-${id}`, { id: `out-${id}`, type: 'expense', amount: size * 10, date: `${ym}-${day}`, category: 'Food', description: `QA food ${id}`, sourceAccountId: 'cash' });
    }
    await expect.poll(async () => (await data.get('accounts/cash'))?.balance, { timeout: 45000 }).toBe(1630);

    for (const { path, total, before, after } of [
        { path: '/#/income', total: page.getByText('Received Income', { exact: true }).locator('../..').getByRole('heading', { level: 3 }), before: '$400', after: '$300' },
        { path: '/#/expenses', total: page.locator('[aria-label="Expense totals"] h3'), before: '$40', after: '$30' },
    ]) {
        await page.goto(path); await page.reload();
        await expect(total, `${path} this month`).toHaveText(before, { timeout: 20000 });
        const header = page.locator('header').filter({ has: page.getByRole('button', { name: 'Custom', exact: true }) });
        await header.getByRole('button', { name: 'Custom', exact: true }).click();
        await expect(header.getByText(`${shown} · pick 2 dates`, { exact: true }), `${path} says which month it shows`).toBeVisible();
        await expect(header.getByText('Today', { exact: true })).toHaveCount(0);
        await expect(total, `${path} before two dates`).toHaveText(before);
        await header.getByLabel('Start date', { exact: true }).fill(`${month(-1)}-01`);
        await expect(header.getByText(`${shown} · pick 2 dates`, { exact: true }), `${path} with one date`).toBeVisible();
        await expect(total, `${path} with one date`).toHaveText(before);
        await header.getByLabel('End date', { exact: true }).fill(`${month(-1)}-15`);
        await expect(total, `${path} with two dates`).toHaveText(after);
        await expect(header.getByText(/pick 2 dates/)).toHaveCount(0);
        await page.screenshot({ path: test.info().outputPath(`custom${path.replace('/#/', '-')}.png`) });
        await header.getByLabel('Start date', { exact: true }).fill(`${month(-1)}-15`);
        await header.getByLabel('End date', { exact: true }).fill(`${month(-1)}-01`);
        await expect(total, `${path} with the dates the other way around`).toHaveText(after);
        await header.getByRole('button', { name: 'Monthly', exact: true }).click();
        await expect(total, `${path} back to the month`).toHaveText(before);
    }
});
