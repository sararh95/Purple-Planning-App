import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/** BL-087: money owed on an account that no debt links to is counted, so it must be visible and removable. */
const orphan = { id: 'old-pay-later', name: 'Old Pay Later', type: 'bnpl', balance: -58.38 };
const mirror = { id: 'card-account', name: 'Linked Card', type: 'credit_card', balance: -120 };
const card = { id: 'card', name: 'Linked Card', type: 'credit_card', balance: 120, rate: 20, minPayment: 25, linkedAccountId: mirror.id };

const manage = async (page: Page) => {
    await page.goto('/#/dashboard');
    await page.reload();
    await page.getByRole('button', { name: 'Manage Accounts', exact: true }).click();
    return page.getByRole('dialog', { name: 'Manage Accounts' });
};
const totalDebt = (page: Page, amount: string) =>
    expect(page.getByText('Total Debt', { exact: true }).locator('..').getByText(amount, { exact: true })).toBeVisible();

async function seed(page: Page, request: Parameters<typeof financeEmulator>[1], tag: string) {
    await signUp(page, tag);
    const data = await financeEmulator(page, request);
    await data.set(`accounts/${orphan.id}`, orphan);
    await data.set(`accounts/${mirror.id}`, mirror);
    await data.set(`debts/${card.id}`, card);
    return data;
}

test('R1 a pay later account with no debt is listed once and can be deleted', async ({ page, request }) => {
    const data = await seed(page, request, 'unlinked-delete');
    await page.goto('/#/dashboard');
    await page.reload();
    await totalDebt(page, '$178.38');
    const dialog = await manage(page);
    await expect(dialog.getByText(card.name, { exact: true })).toHaveCount(1);
    await expect(dialog.getByText(orphan.name, { exact: true })).toHaveCount(1);
    await expect(dialog.getByText('$58.38', { exact: true })).toBeVisible();

    page.once('dialog', question => {
        expect(question.message()).toBe('Are you sure you want to delete this account?');
        void question.accept();
    });
    await dialog.getByTitle('Delete Account').click();
    await expect(dialog.getByText(orphan.name, { exact: true })).toHaveCount(0);
    await expect.poll(() => data.get(`accounts/${orphan.id}`)).toBeNull();

    await manage(page);
    await expect(page.getByRole('dialog', { name: 'Manage Accounts' }).getByText(orphan.name, { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await totalDebt(page, '$120');
    expect(await data.get(`debts/${card.id}`)).toEqual(card);
    expect(await data.get(`accounts/${mirror.id}`)).toEqual(mirror);
});

test('R2 its balance can be corrected and stays money owed', async ({ page, request }) => {
    const data = await seed(page, request, 'unlinked-edit');
    const dialog = await manage(page);
    await dialog.getByTitle('Edit Account').click();
    const balance = dialog.locator('input[type="number"]').first();
    await expect(balance).toHaveValue('58.38');
    await balance.fill('30');
    await dialog.getByRole('button', { name: /^Update Account/ }).click();
    await expect.poll(async () => (await data.get(`accounts/${orphan.id}`))?.balance).toBe(-30);
    expect(await data.get(`debts/${card.id}`)).toEqual(card);
});

test('G1 a linked pair shows one row that opens Debt Manager', async ({ page, request }) => {
    await seed(page, request, 'unlinked-guard');
    const dialog = await manage(page);
    await expect(dialog.getByText(card.name, { exact: true })).toHaveCount(1);
    await expect(dialog.getByTitle('Go to Debt Manager')).toHaveCount(1);
});
