import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test.use({ timezoneId: 'America/Los_Angeles' });

test('Planning creates a goal without a deadline and no invented monthly commitment', async ({ page, request }) => {
    test.setTimeout(60000);
    await signUp(page, 'goal-no-deadline'); const data = await financeEmulator(page, request);
    await page.goto('/#/planning'); await page.getByRole('button', { name: 'New Goal', exact: true }).click();
    await page.getByPlaceholder('e.g. Vacation, Car Repairs').fill('No deadline goal');
    await page.getByPlaceholder('0.00').fill('500');
    await page.getByRole('button', { name: 'Create Goal', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New Savings Goal', exact: true })).toHaveCount(0);
    await expect(page.getByText('No monthly plan; no completion estimate.', { exact: true })).toBeVisible();
    const goals = await data.list('goals'); expect(goals).toHaveLength(1);
    expect(goals[0]).toMatchObject({ targetAmount: 500, savedAmount: 0, monthlyContribution: 0 });
    expect(goals[0].deadline ?? null).toBeNull();
    await page.reload(); await expect(page.getByText('No monthly plan; no completion estimate.', { exact: true })).toBeVisible();
    await page.goto('/#/sinking-funds'); await page.getByRole('button', { name: 'Add Funds', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Amount to add').fill('25');
    await page.getByRole('dialog').getByRole('button', { name: 'Add Funds', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await data.get(`goals/${goals[0].id}`)).savedAmount).toBe(25);
    expect(await data.list('transactions')).toHaveLength(0);
});

test('two-tab goal funding earmarks once per action and leaves cash and net worth unchanged', async ({ page, request, context }) => {
    test.setTimeout(90000); page.setDefaultTimeout(10000);
    await signUp(page, 'goal-funding'); const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Goal cash', type: 'checking', balance: 1000.25 });
    await data.set('goals/goal', { id: 'goal', name: 'Synthetic goal', targetAmount: 500, savedAmount: 100, monthlyContribution: 40, type: 'short-term' });
    await page.goto('/#/goals');
    const other = await context.newPage(); await other.goto('/#/goals');
    for (const [tab, amount] of [[page, '50'], [other, '25']] as const) {
        await tab.getByRole('button', { name: /Add Funds/ }).click();
        await tab.getByRole('dialog').getByLabel('Amount to add').fill(amount);
    }
    await Promise.all([page, other].map(tab => tab.getByRole('dialog').getByRole('button', { name: 'Add Funds', exact: true }).click()));
    await expect(page.getByRole('dialog')).toHaveCount(0); await expect(other.getByRole('dialog')).toHaveCount(0);
    await expect.poll(async () => (await data.get('goals/goal')).savedAmount).toBe(175);
    expect(await data.list('goalCommands')).toHaveLength(2);
    expect(await data.list('transactions')).toHaveLength(0);
    expect((await data.get('accounts/cash')).balance).toBe(1000.25);
    await other.close(); await page.reload();
    await page.goto('/#/dashboard');
    await expect(page.getByRole('region', { name: 'Safe To Spend' }).locator('p.text-4xl')).toHaveText('$825.25');
    await expect(page.getByRole('heading', { name: 'Net Worth', exact: true }).locator('../..').getByText('$1,000.25', { exact: true })).toBeVisible();
    await page.goto('/#/planning');
    await page.getByRole('button', { name: /Contribute/ }).click();
    await page.getByRole('dialog').getByLabel('Amount to add').fill('10');
    await context.setOffline(true);
    await page.getByRole('dialog').getByRole('button', { name: 'Add Funds', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Add Funds', exact: true })).toBeEnabled({ timeout: 15000 });
    await expect(page.getByRole('dialog').getByLabel('Amount to add')).toHaveValue('10');
    await context.setOffline(false);
    expect((await data.get('goals/goal')).savedAmount).toBe(175);
    await page.getByRole('dialog').getByRole('button', { name: 'Add Funds', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(async () => (await data.get('goals/goal')).savedAmount).toBe(185);
    expect(await data.list('goalCommands')).toHaveLength(3);
    expect(await data.list('transactions')).toHaveLength(0);
    expect((await data.get('accounts/cash')).balance).toBe(1000.25);
    await page.reload();
    await expect(page.getByText('$185.00 / $500.00', { exact: true })).toBeVisible();
});

test('goal editor previews its persisted monthly rate and preserves a local removable deadline', async ({ page, request }) => {
    test.setTimeout(60000);
    await signUp(page, 'goal-date'); const data = await financeEmulator(page, request);
    await data.set('goals/goal', { id: 'goal', name: 'Goal dates', targetAmount: 1000, savedAmount: 100, monthlyContribution: 40, deadline: '2027-01-01', type: 'short-term' });
    await page.goto('/#/sinking-funds');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Target date')).toHaveValue('2027-01-01');
    const future = await page.evaluate(() => { const d = new Date(); d.setMonth(d.getMonth() + 4); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
    await page.getByLabel('Target date').fill(future);
    await page.getByRole('button', { name: 'weekly', exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Needed by deadline: $225.00/mo', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Monthly contribution', { exact: true })).toHaveValue('40');
    await page.getByLabel('Monthly contribution', { exact: true }).fill('225');
    await page.getByRole('button', { name: /Update Goal/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await data.get('goals/goal')).toMatchObject({ deadline: future, monthlyContribution: 225, frequency: 'weekly', savedAmount: 100 });
    await page.reload();
    await expect(page.getByText('+$51.92', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Target date').fill('');
    await page.getByRole('button', { name: /Update Goal/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await data.get('goals/goal')).deadline).toBeNull();
    expect((await data.get('goals/goal')).monthlyContribution).toBe(225);
    await page.reload(); await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Target date')).toHaveValue('');
});

test('goal simulator persists one-time and monthly changes together and starts a fresh next preview', async ({ page, request }) => {
    test.setTimeout(60000);
    await signUp(page, 'goal-simulator'); const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Cash', type: 'checking', balance: 1000 });
    await data.set('goals/goal', { id: 'goal', name: 'Goal simulator', targetAmount: 500, savedAmount: 100, monthlyContribution: 40, type: 'short-term' });
    await page.goto('/#/goals'); await page.getByText('"What-If" Simulator', { exact: true }).click();
    await page.getByLabel('Extra monthly savings').fill('50'); await page.getByLabel('One-time contribution').fill('25');
    await page.getByRole('button', { name: /Commit to This Plan/ }).click();
    await expect(page.getByLabel('One-time contribution')).toHaveCount(0);
    expect(await data.get('goals/goal')).toMatchObject({ savedAmount: 125, monthlyContribution: 90 });
    expect((await data.get('accounts/cash')).balance).toBe(1000);
    expect(await data.list('transactions')).toHaveLength(0); expect(await data.list('goalCommands')).toHaveLength(1);
    await page.reload(); await page.getByText('"What-If" Simulator', { exact: true }).click();
    await expect(page.getByLabel('Extra monthly savings')).toHaveValue('0');
    await expect(page.getByLabel('One-time contribution')).toHaveValue('0');
    await expect(page.getByRole('button', { name: /Commit to This Plan/ })).toBeDisabled();
});

test('a stale goal editor preserves concurrent funding and refuses an intentional conflicting rate change', async ({ page, request, context }) => {
    test.setTimeout(90000);
    await signUp(page, 'goal-edit-concurrency'); const data = await financeEmulator(page, request);
    await data.set('goals/goal', { id: 'goal', name: 'Concurrent goal', targetAmount: 500, savedAmount: 100, monthlyContribution: 40, type: 'short-term' });
    await page.goto('/#/sinking-funds'); await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const other = await context.newPage(); await other.goto('/#/goals');
    const commitIncrease = async (monthly: string, once: string) => {
        await other.getByText('"What-If" Simulator', { exact: true }).click();
        await other.getByLabel('Extra monthly savings').fill(monthly); await other.getByLabel('One-time contribution').fill(once);
        await other.getByRole('button', { name: /Commit to This Plan/ }).click();
        await expect(other.getByLabel('One-time contribution')).toHaveCount(0);
    };
    await commitIncrease('50', '25');
    await page.getByPlaceholder('e.g. Dream Vacation').fill('Renamed goal');
    await page.getByRole('button', { name: /Update Goal/ }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await data.get('goals/goal')).toMatchObject({ name: 'Renamed goal', savedAmount: 125, monthlyContribution: 90 });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Monthly contribution', { exact: true }).fill('60');
    await commitIncrease('50', '0');
    await page.getByRole('button', { name: /Update Goal/ }).click();
    await expect(page.getByRole('button', { name: /Update Goal/ })).toBeEnabled();
    await expect(page.getByLabel('Monthly contribution', { exact: true })).toHaveValue('60');
    expect((await data.get('goals/goal')).monthlyContribution).toBe(140);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.reload(); await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Monthly contribution', { exact: true })).toHaveValue('140');
    await other.close();
});


test('goal deadline and chosen plan persist consistently across creation and goal pages', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'goal-shared-plan'); const data = await financeEmulator(page, request);
    const deadline = await page.evaluate(() => { const now = new Date(); const last = new Date(now.getFullYear(), now.getMonth() + 7, 0).getDate(); return new Date(now.getFullYear(), now.getMonth() + 6, Math.min(now.getDate(), last)).toLocaleDateString('en-CA'); });
    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'New Goal', exact: true }).click();
    await page.getByPlaceholder('e.g. Vacation, Car Repairs').fill('Shared goal');
    await page.getByPlaceholder('0.00').fill('600');
    await page.getByLabel('Target date', { exact: true }).fill(deadline);
    await page.getByLabel('Monthly contribution', { exact: true }).fill('80');
    await page.getByRole('button', { name: 'Create Goal', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New Savings Goal', exact: true })).toHaveCount(0);
    const goals = await data.list('goals'); expect(goals).toHaveLength(1);
    expect(goals[0]).toMatchObject({ targetAmount: 600, deadline, monthlyContribution: 80 });
    for (const route of ['planning', 'goals', 'sinking-funds']) {
        await page.goto(`/#/${route}`); await page.reload();
        await expect(page.getByText('Chosen monthly plan: $80.00/mo', { exact: true })).toBeVisible();
        await expect(page.getByText('Needed by deadline: $100.00/mo', { exact: true })).toBeVisible();
        await expect(page.getByText(/Estimated completion: .*\(after deadline\)/)).toBeVisible();
        await expect(page.getByText('No sinking funds yet. Create one to save for irregular expenses!', { exact: true })).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Target date', { exact: true }).fill('');
    await page.getByRole('button', { name: /Update Goal/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await data.get(`goals/${goals[0].id}`)).monthlyContribution).toBe(80);
    await page.goto('/#/goals');
    await page.getByRole('button', { name: /Create New Goal/ }).click();
    await page.getByPlaceholder('e.g., Dream Home, Hawaii Trip').fill('Goals-created');
    await page.locator('input[type=number]').first().fill('300');
    await page.getByLabel('Target date', { exact: true }).fill(deadline);
    await page.getByLabel('Monthly contribution', { exact: true }).fill('50');
    await page.getByRole('button', { name: /Start Tracking Goal/ }).click();
    await expect.poll(async () => (await data.list('goals')).find(g => g.name === 'Goals-created')?.deadline).toBe(deadline);
    await page.reload();
    await expect(page.getByText('Chosen monthly plan: $50.00/mo', { exact: true })).toBeVisible();
    expect(await data.list('transactions')).toHaveLength(0);
});
