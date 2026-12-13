import { expect, test } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('G7 auto-pay payer reduces Checking by the same $20 released from the bill reserve', async ({ page, request }) => {
    test.setTimeout(90_000);
    const now = new Date();
    const testNow = new Date(now.getFullYear(), now.getMonth(), Math.max(2, now.getDate()), 12);
    const yesterday = new Date(testNow.getFullYear(), testNow.getMonth(), testNow.getDate() - 1);
    const due = yesterday.toLocaleDateString('en-CA');
    await page.clock.setFixedTime(testNow);
    await signUp(page, 'autopay-payer');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Checking', type: 'checking', balance: 100 });
    await data.set('subscriptions/stream', { id: 'stream', name: 'Stream', category: 'Entertainment', cost: 20,
        logoColor: '#fff', logoText: 'S', logoBg: '#000', usage: 'High', renewalType: 'Automatic',
        frequency: 'Monthly', startDate: due, renewalDate: due, autoPayEnabled: true });
    await page.goto('/#/expenses');
    const tile = page.locator('main .grid.grid-cols-2 h3').first();
    await expect(tile).toHaveText('$80.00');
    const confirm = page.getByRole('button', { name: 'Yes, I Paid It' });
    await expect(confirm).toBeVisible({ timeout: 25_000 });
    const picker = page.getByRole('combobox', { name: 'Paid From' });
    if (await picker.count()) await picker.selectOption('account:checking');
    await confirm.click();

    const id = `subscription_stream_${due}`;
    await expect.poll(() => data.get(`_paymentState/tx_${id}`), { timeout: 20_000 }).not.toBeNull();
    const rows = await data.list('transactions');
    const checking = await data.get('accounts/checking');
    await page.reload();
    await expect(page.getByText('Stream (Auto-Pay)', { exact: true })).toBeVisible();
    const available = await tile.textContent();
    console.log(`G7 emulator rows=${JSON.stringify(rows)} checking=${checking?.balance} safeToSpend=${available}`);
    expect.soft(rows).toHaveLength(1);
    expect.soft(rows[0]).toMatchObject({ id, sourceAccountId: 'checking', type: 'expense', amount: 20,
        linkedSubscriptionId: 'stream', linkedSubscriptionDate: due });
    expect.soft(rows[0]).not.toHaveProperty('sourceDebtId');
    expect.soft(checking?.balance).toBe(80);
    expect.soft(available).toBe('$80.00');
});
