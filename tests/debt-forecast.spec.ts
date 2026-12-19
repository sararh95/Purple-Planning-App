import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('one strategy controls the debt list and persisted simulator plan', async ({ page, request }) => {
    await signUp(page, 'forecast-strategy'); const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'Forecast loan', type: 'loan', balance: 1000, minPayment: 50, rate: 5 });
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Snowball Smallest Balance', exact: true }).click();
    await page.getByRole('button', { name: /Save Plan/ }).click();
    await expect.poll(async () => (await data.get('settings/preferences'))?.payoffPlan?.strategy).toBe('snowball');
    expect((await data.get('settings/preferences')).debtStrategy).toBe('snowball');
    await page.reload();
    await expect(page.getByRole('button', { name: 'snowball', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Debt options for Forecast loan' }).click();
    await page.getByRole('button', { name: /Adjust Target/ }).click();
    await page.getByRole('spinbutton', { name: 'Monthly target', exact: true }).fill('100');
    await page.getByRole('button', { name: 'Save Target', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await data.get('debts/loan')).targetPayment).toBe(100);
    expect((await data.get('debts/loan')).projectedInstallments).toBeUndefined();
    await page.reload();
    await page.getByRole('button', { name: 'Debt options for Forecast loan' }).click();
    await page.getByRole('button', { name: /Adjust Target/ }).click();
    await expect(page.getByRole('spinbutton', { name: 'Monthly target', exact: true })).toHaveValue('100');
    expect((await data.get('debts/loan')).balance).toBe(1000);
});

test('a capped zero-interest simulator explains its limit through reload', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'forecast-limit');
    const data = await financeEmulator(page, request);
    const debt = { id: 'slow', name: 'Synthetic slow loan', balance: 1000, rate: 0, minPayment: 1 };
    await data.set('debts/slow', debt);
    await data.set('settings/preferences', { onboardingCompleted: true, payoffPlan: { strategy: 'avalanche', extraPayment: 0, oneTimePayment: 0 } });
    await page.goto('/#/debt');
    for (let attempt = 0; attempt < 2; attempt++) {
        await expect(page.getByRole('region', { name: 'Minimum payments only', exact: true }).getByText('Synthetic slow loan still has a balance after 600 months.', { exact: true })).toBeVisible();
        await expect(page.getByRole('region', { name: 'This plan', exact: true }).getByText('Synthetic slow loan still has a balance after 600 months.', { exact: true })).toBeVisible();
        await expect(page.getByText('Beyond forecast limit', { exact: true })).toHaveCount(0);
        await expect(page.getByText('Savings unavailable', { exact: true })).toBeVisible();
        await expect(page.getByText('Simplified monthly-interest estimate.', { exact: false })).toBeVisible();
        await expect(page.getByText('interest grows faster', { exact: false })).toHaveCount(0);
        if (attempt === 0) await page.reload();
    }
    expect(await data.get('debts/slow')).toEqual(debt);
    expect(await data.list('transactions')).toEqual([]);
});

test('debt cards distinguish capped and completed forecasts after reload without changing balances', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'forecast');
    const data = await financeEmulator(page, request);
    const debts = [
        { id: 'capped', name: 'Synthetic capped loan', balance: 1000, rate: 0, minPayment: 1 },
        { id: 'complete', name: 'Synthetic completed forecast', balance: 1000, rate: 0, minPayment: 100 },
        { id: 'zero', name: 'Synthetic zero payment', balance: 1000, rate: 0, minPayment: 0 },
        { id: 'interest', name: 'Synthetic interest only', balance: 1000, rate: 12, minPayment: 10 },
    ];
    for (const debt of debts) await data.set(`debts/${debt.id}`, debt);
    await data.set('accounts/cash', { id: 'cash', name: 'Synthetic cash', type: 'checking', balance: 2000 });
    await page.goto('/#/debt');
    for (let attempt = 0; attempt < 2; attempt++) {
        await expect(page.getByText('Balance remains after 360 months', { exact: true })).toBeVisible();
        await expect(page.getByText('$640.00 left', { exact: true })).toBeVisible();
        await expect(page.getByText('Debt Free by', { exact: false })).toHaveCount(1);
        await expect(page.getByText('Choose a positive monthly payment to reduce this balance.', { exact: true })).toBeVisible();
        await expect(page.getByText('This payment does not reduce the balance.', { exact: false })).toBeVisible();
        if (attempt === 0) await page.reload();
    }
    for (const debt of debts) expect(await data.get(`debts/${debt.id}`)).toEqual(debt);
    expect((await data.get('accounts/cash')).balance).toBe(2000);
    expect(await data.list('transactions')).toEqual([]);
});
