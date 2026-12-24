import { expect, test, type Locator, type Page } from '@playwright/test';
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
    const dialog = page.getByRole('dialog', { name: 'Manage Accounts' });
    // Cached accounts can arrive before the debt that links one of them.
    await expect(dialog.getByTitle('Go to Debt Manager')).toHaveCount(1);
    return dialog;
};
const orphanRow = (dialog: Locator) => dialog.getByText(orphan.name, { exact: true }).locator('../../..');
const totalDebt = (page: Page, amount: string) =>
    expect(page.getByText('Total Debt', { exact: true }).locator('..').getByText(amount, { exact: true })).toBeVisible();

test.beforeEach(({}, testInfo) => { testInfo.setTimeout(90_000); });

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
    await orphanRow(dialog).getByTitle('Delete Account').click();
    await expect(dialog.getByText(orphan.name, { exact: true })).toHaveCount(0);
    await expect.poll(() => data.get(`accounts/${orphan.id}`)).toBeNull();

    await manage(page);
    await expect(page.getByRole('dialog', { name: 'Manage Accounts' }).getByText(orphan.name, { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await totalDebt(page, '$120');
    expect(await data.get(`debts/${card.id}`)).toEqual(card);
    expect(await data.get(`accounts/${mirror.id}`)).toEqual(mirror);
});

test('R2 it offers no Edit, since the account form cannot hold money owed', async ({ page, request }) => {
    await seed(page, request, 'unlinked-no-edit');
    const dialog = await manage(page);
    const row = orphanRow(dialog);
    await expect(row.getByText('An old entry that Debt Manager does not use. Check what you owe there, then delete this row.')).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(1);
    await expect(row.getByTitle('Delete Account')).toBeVisible();
});

test('G1 a linked pair shows one row that opens Debt Manager', async ({ page, request }) => {
    await seed(page, request, 'unlinked-guard');
    const dialog = await manage(page);
    await expect(dialog.getByText(card.name, { exact: true })).toHaveCount(1);
    await expect(dialog.getByTitle('Go to Debt Manager')).toHaveCount(1);
});
