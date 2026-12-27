import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/** BL-O170. A goal can be deleted on Goals and on Sinking Funds. Its money is free again, nothing else moves. */
const goal = (id: string, name: string, savedAmount: number) => ({ id, name, targetAmount: 500, savedAmount, monthlyContribution: 20, type: 'short-term' });
const safeToSpend = async (page: Page, amount: string) => {
    await page.goto('/#/dashboard');
    await expect(page.getByRole('region', { name: 'Safe To Spend' }).locator('p.text-4xl')).toHaveText(amount, { timeout: 20000 });
};

test('a goal is deleted after a question, on both pages, and only its reserve is gone', async ({ page, request, context }) => {
    test.setTimeout(120_000); page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(page, 'goal-delete'); const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'QA Cash', type: 'checking', balance: 1000 });
    await data.set('goals/trip', goal('trip', 'QA Trip', 300));
    await data.set('goals/house', goal('house', 'QA House', 50));
    await data.set('goals/bike', goal('bike', 'QA Bike', 0));
    await safeToSpend(page, '$650.00');

    await page.goto('/#/goals');
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'Delete QA Trip', exact: true }).click();
    await expect(dialog).toContainText('Its target, date and monthly plan go with it. The $300.00 set aside for it is no longer reserved. No account balance and no transaction changes. This cannot be undone.');
    await page.screenshot({ path: test.info().outputPath('goal-delete-question.png') });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await data.list('goals')).toHaveLength(3);

    // The amount changes while the question is open: refused, and the question shows the new amount.
    await page.getByRole('button', { name: 'Delete QA House', exact: true }).click();
    await expect(dialog).toContainText('The $50.00 set aside');
    await data.set('goals/house', goal('house', 'QA House', 60));
    await expect(page.getByText('$60', { exact: false }).first()).toBeVisible();
    await expect(dialog, 'the words stay as they were read').toContainText('The $50.00 set aside');
    await dialog.getByRole('button', { name: 'Delete goal', exact: true }).click();
    await expect(dialog).toContainText('The $60.00 set aside');
    expect(await data.list('goals')).toHaveLength(3);
    await data.set('goals/house', goal('house', 'QA House', 50));
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

    // Offline: nothing is deleted, the question stays, and the goal stays on the page.
    await page.getByRole('button', { name: 'Delete QA Trip', exact: true }).click();
    await context.setOffline(true);
    try {
        await dialog.getByRole('button', { name: 'Delete goal', exact: true }).click();
        await expect(dialog.getByRole('button', { name: 'Delete goal', exact: true })).toBeEnabled({ timeout: 30000 });
        await expect(page.getByRole('heading', { name: 'QA Trip', exact: true })).toBeVisible();
    } finally { await context.setOffline(false); }
    expect(await data.list('goals')).toHaveLength(3);

    await dialog.getByRole('button', { name: 'Delete goal', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'QA Trip', exact: true })).toHaveCount(0);
    await safeToSpend(page, '$950.00');

    await page.goto('/#/sinking-funds');
    await page.getByRole('button', { name: 'Delete QA Bike', exact: true }).click();
    await expect(dialog).toContainText('Its target, date and monthly plan go with it. No account balance');
    await page.screenshot({ path: test.info().outputPath('fund-delete-question.png') });
    await dialog.getByRole('button', { name: 'Delete goal', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'QA Bike', exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'QA House', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Delete QA/ })).toHaveCount(1);
    expect((await data.list('goals')).map(row => row.id)).toEqual(['house']);
    expect((await data.get('accounts/cash')).balance).toBe(1000);
    expect(await data.list('transactions')).toHaveLength(0);
});

test('a reopened month can be closed again after its goal was deleted', async ({ page, request }) => {
    test.setTimeout(120_000); page.setDefaultTimeout(20000);
    await signUp(page, 'goal-delete-month'); const data = await financeEmulator(page, request);
    const now = new Date();
    const month = new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString('en-CA').slice(0, 7);
    await data.set('accounts/cash', { id: 'cash', name: 'QA Cash', type: 'checking', balance: 1000 });
    await data.set('budgets/food', { id: 'food', month, category: 'Food', limit: 70, spent: 0 });
    // BL-103: the $50 for the goal is income less spending, not a limit that was not used.
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${month}-05`, amount: 50, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('goals/trip', goal('trip', 'QA Trip', 150));
    await data.set('goals/house', goal('house', 'QA House', 10));
    await data.set(`monthlyClosures/${month}`, { id: month, isClosed: false, status: 'draft', dateClosed: `${month}-28`, totalSpend: 0, totalLimit: 50, surplus: 50,
        selectedAction: 'sinking_fund', targetGoalId: 'trip', appliedGoal: { id: 'trip', amount: 50 }, carryAmount: 0, effectsVersion: 1 });

    await page.goto('/#/goals');
    await page.getByRole('button', { name: 'Delete QA Trip', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete goal', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'QA Trip', exact: true })).toHaveCount(0);

    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: /Close Month|Prepare Month End|Resume Month End/ }).click();
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) await page.getByRole('button', { name, exact: false }).click();
    const picker = page.locator('select').filter({ has: page.locator('option[value="house"]') });
    if (!await picker.isVisible()) await page.getByRole('button', { name: /Save to Sinking Fund/ }).click();
    await expect(picker, 'a deleted goal is not shown as another goal').toHaveValue('');
    await picker.selectOption('house');
    await page.getByRole('button', { name: /Next: Prepare Budgets/ }).click();
    await page.getByRole('button', { name: /Create & Review/ }).click();
    await page.getByRole('button', { name: /Confirm & Close Month/ }).click();
    await expect.poll(async () => (await data.get(`monthlyClosures/${month}`)).status, { timeout: 20000 }).toBe('finalized');
    expect((await data.get(`monthlyClosures/${month}`)).appliedGoal).toEqual({ id: 'house', amount: 50 });
    expect((await data.get('goals/house')).savedAmount).toBe(60);
    expect(await data.list('goals')).toHaveLength(1);
});
