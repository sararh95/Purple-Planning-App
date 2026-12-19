import { expect, test, type Locator, type Page } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const recurringFrequencies = ['weekly', 'bi-weekly'] as const;
const refusal = 'Enter a first payment date for weekly or every-two-weeks payments.';

function creditCard(id: string, frequency: 'monthly' | typeof recurringFrequencies[number] = 'monthly') {
    return { id, name: 'Card ' + id, type: 'credit_card', balance: 2000, minPayment: 50, rate: 12, dueDate: 18, frequency };
}

async function openEdit(page: Page, name: string) {
    await page.getByRole('button', { name: 'Debt options for ' + name, exact: true }).click();
    await page.getByRole('button', { name: 'Edit Details' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Debt' });
    await expect(dialog).toBeVisible();
    return dialog;
}

const nameInput = (dialog: Locator) => dialog.getByPlaceholder('e.g., Chase Sapphire');
const balanceInput = (dialog: Locator) => dialog.getByPlaceholder('0.00', { exact: true });
const limitInput = (dialog: Locator) => dialog.getByPlaceholder('5000', { exact: true });
const dateInput = (dialog: Locator) => dialog.getByLabel('First payment date');
const frequencyInput = (dialog: Locator) => dialog.getByLabel('Payment frequency');
const saveButton = (dialog: Locator) => dialog.getByRole('button', { name: 'Save Changes', exact: true });
const successToast = (page: Page, name: string) => page.getByText(name + ' updated successfully!', { exact: true });

async function saveEdit(page: Page, dialog: Locator, name: string) {
    await saveButton(dialog).click();
    await expect(successToast(page, name)).toBeVisible();
    await expect(dialog).toHaveCount(0);
}

for (const limit of [5000, 0]) {
    test('R1 clears a saved credit limit of ' + limit + ' and retains the date', async ({ page, request }, testInfo) => {
        await signUp(page, 'clear-limit');
        const data = await financeEmulator(page, request);
        const card = { ...creditCard('r1-' + limit), creditLimit: limit, startDate: firstOfThisMonth() };
        const path = 'debts/' + card.id;
        await data.set(path, card);
        await page.goto('/#/debt');

        const dialog = await openEdit(page, card.name);
        expect(await limitInput(dialog).inputValue(), 'a saved limit is displayed, including zero').toBe(String(limit));
        await limitInput(dialog).fill('');
        const renamed = card.name + ' renamed';
        await nameInput(dialog).fill(renamed);
        await saveEdit(page, dialog, renamed);
        await expect(page.getByRole('button', { name: 'Debt options for ' + renamed, exact: true })).toBeVisible();

        const saved = await data.get(path);
        expect(saved, 'saved creditLimit key was removed').not.toHaveProperty('creditLimit');
        expect(saved).toMatchObject({ name: renamed, startDate: card.startDate });
        await page.reload();
        const reopened = await openEdit(page, renamed);
        await expect(limitInput(reopened)).toHaveValue('');
        if (limit === 5000) await reopened.screenshot({ path: testInfo.outputPath('cleared-credit-limit.png') });
    });
}

test('R2 clears the first payment date when switching to Monthly and retains the limit', async ({ page, request }) => {
    await signUp(page, 'clear-date');
    const data = await financeEmulator(page, request);
    const card = { ...creditCard('r2', 'weekly'), startDate: firstOfThisMonth(), creditLimit: 5000 };
    const path = 'debts/' + card.id;
    await data.set(path, card);
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    await expect(dateInput(dialog)).toHaveValue(card.startDate);
    await dateInput(dialog).fill('');
    await frequencyInput(dialog).selectOption('monthly');
    await saveEdit(page, dialog, card.name);

    const saved = await data.get(path);
    expect(saved, 'saved startDate key was removed').not.toHaveProperty('startDate');
    expect(saved).toMatchObject({ frequency: 'monthly', creditLimit: card.creditLimit });
    await page.reload();
    const reopened = await openEdit(page, card.name);
    await expect(frequencyInput(reopened)).toHaveValue('monthly');
    await frequencyInput(reopened).selectOption('weekly');
    await expect(dateInput(reopened)).toHaveValue('');
});

for (const frequency of recurringFrequencies) {
    for (const initialFrequency of [frequency, 'monthly'] as const) {
        test('R3 refuses a cleared date saving ' + frequency + ' from ' + initialFrequency, async ({ page, request }, testInfo) => {
            await signUp(page, 'refuse-clear');
            const data = await financeEmulator(page, request);
            const card = { ...creditCard('r3-' + frequency + '-from-' + initialFrequency, initialFrequency), startDate: firstOfThisMonth() };
            const path = 'debts/' + card.id;
            await data.set(path, card);
            expect(await data.get('monthlyClosures/' + card.startDate.slice(0, 7))).toBeNull();
            await page.goto('/#/debt');

            const dialog = await openEdit(page, card.name);
            await expect(frequencyInput(dialog)).toHaveValue(initialFrequency);
            if (initialFrequency === 'monthly') await frequencyInput(dialog).selectOption(frequency);
            await expect(dateInput(dialog)).toHaveValue(card.startDate);
            await dateInput(dialog).fill('');
            const renamed = card.name + ' renamed';
            await nameInput(dialog).fill(renamed);
            await balanceInput(dialog).fill('1900');

            const savedState = async () => {
                const [debt, commands, transactions] = await Promise.all([
                    data.get(path),
                    data.list('debtCorrectionCommands'),
                    data.list('transactions'),
                ]);
                return { debt, commands, transactions };
            };
            const before = await savedState();
            expect(before).toEqual({ debt: card, commands: [], transactions: [] });

            await dialog.locator('form').evaluate((form: HTMLFormElement) => { form.noValidate = true; });
            await saveButton(dialog).click();
            const error = page.getByText(refusal, { exact: true });
            const success = successToast(page, renamed);
            await expect(error.or(success)).toBeVisible();
            expect.soft(await error.isVisible(), 'save command shows the exact date refusal').toBe(true);
            expect.soft(await success.isVisible(), 'a refused edit shows no success toast').toBe(false);
            expect(await savedState(), 'refusal leaves the full debt, correction receipts and transactions intact').toEqual(before);

            await expect(dialog).toBeVisible();
            await expect(frequencyInput(dialog)).toHaveValue(frequency);
            await expect(dateInput(dialog)).toHaveValue('');
            await expect(nameInput(dialog)).toHaveValue(renamed);
            await expect(balanceInput(dialog)).toHaveValue('1900');
            if (frequency === 'weekly' && initialFrequency === 'monthly') {
                await page.screenshot({ path: testInfo.outputPath('date-clear-refusal.png') });
            }
        });
    }
}

test('R4 clears both fields in one edit and preserves every other field', async ({ page, request }) => {
    await signUp(page, 'clear-both');
    const data = await financeEmulator(page, request);
    const card = { ...creditCard('r4', 'weekly'), targetPayment: 300 };
    const path = 'debts/' + card.id;
    await data.set(path, { ...card, startDate: firstOfThisMonth(), creditLimit: 5000 });
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    await dateInput(dialog).fill('');
    await limitInput(dialog).fill('');
    await frequencyInput(dialog).selectOption('monthly');
    await saveEdit(page, dialog, card.name);

    const saved = await data.get(path);
    expect.soft(saved, 'saved creditLimit key was removed').not.toHaveProperty('creditLimit');
    expect.soft(saved, 'saved startDate key was removed').not.toHaveProperty('startDate');
    expect(saved).toEqual({ ...card, frequency: 'monthly' });
});

for (const frequency of recurringFrequencies) {
    test('G1 ' + frequency + ' keeps native required feedback and saves a replacement date', async ({ page, request }) => {
        await signUp(page, 'required-date');
        const data = await financeEmulator(page, request);
        const card = { ...creditCard('g1-' + frequency, frequency), startDate: firstOfThisMonth() };
        const path = 'debts/' + card.id;
        await data.set(path, card);
        await page.goto('/#/debt');

        const dialog = await openEdit(page, card.name);
        const date = dateInput(dialog);
        await date.fill('');
        await saveButton(dialog).click();
        const validity = await date.evaluate((input: HTMLInputElement) => ({
            valueMissing: input.validity.valueMissing,
            message: input.validationMessage,
        }));
        expect(validity.valueMissing).toBe(true);
        expect(validity.message).not.toBe('');
        await expect(dialog).toBeVisible();
        await expect(date).toHaveValue('');
        await expect(frequencyInput(dialog)).toHaveValue(frequency);
        await expect(successToast(page, card.name)).toHaveCount(0);
        expect(await data.get(path)).toEqual(card);

        const replacement = card.startDate.slice(0, 7) + '-08';
        await date.fill(replacement);
        await saveEdit(page, dialog, card.name);
        expect(await data.get(path)).toEqual({ ...card, startDate: replacement });
        await page.reload();
        const reopened = await openEdit(page, card.name);
        await expect(frequencyInput(reopened)).toHaveValue(frequency);
        await expect(dateInput(reopened)).toHaveValue(replacement);
    });
}

test('G2 renaming a Monthly card preserves its limit and retained date', async ({ page, request }) => {
    await signUp(page, 'keep-populated');
    const data = await financeEmulator(page, request);
    const card = { ...creditCard('g2-populated'), creditLimit: 5000, startDate: firstOfThisMonth() };
    const path = 'debts/' + card.id;
    await data.set(path, card);
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    const renamed = card.name + ' renamed';
    await nameInput(dialog).fill(renamed);
    await saveEdit(page, dialog, renamed);
    expect(await data.get(path)).toEqual({ ...card, name: renamed });
});

test('G2 choosing Monthly alone keeps the first payment date', async ({ page, request }) => {
    await signUp(page, 'keep-date');
    const data = await financeEmulator(page, request);
    const card = { ...creditCard('g2-monthly', 'bi-weekly'), startDate: firstOfThisMonth() };
    const path = 'debts/' + card.id;
    await data.set(path, card);
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    await frequencyInput(dialog).selectOption('monthly');
    await saveEdit(page, dialog, card.name);
    expect(await data.get(path)).toEqual({ ...card, frequency: 'monthly' });
    await page.reload();
    const reopened = await openEdit(page, card.name);
    await frequencyInput(reopened).selectOption('weekly');
    await expect(dateInput(reopened)).toHaveValue(card.startDate);
});

test('G2 renaming an older card leaves both optional fields absent', async ({ page, request }) => {
    await signUp(page, 'keep-absent');
    const data = await financeEmulator(page, request);
    const card = creditCard('g2-older');
    const path = 'debts/' + card.id;
    await data.set(path, card);
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    await expect(limitInput(dialog)).toHaveValue('');
    const renamed = card.name + ' renamed';
    await nameInput(dialog).fill(renamed);
    await saveEdit(page, dialog, renamed);
    const saved = await data.get(path);
    expect(saved).not.toHaveProperty('creditLimit');
    expect(saved).not.toHaveProperty('startDate');
    expect(saved).toEqual({ ...card, name: renamed });
});

test('G2 cancel keeps the saved values after clearing a field', async ({ page, request }) => {
    await signUp(page, 'cancel-clear');
    const data = await financeEmulator(page, request);
    const card = { ...creditCard('g2-cancel'), creditLimit: 5000 };
    const path = 'debts/' + card.id;
    await data.set(path, card);
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    await limitInput(dialog).fill('');
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await data.get(path)).toEqual(card);
});

test('G2 restoring the original first payment date before Save keeps it', async ({ page, request }) => {
    await signUp(page, 'restore-date');
    const data = await financeEmulator(page, request);
    const card = { ...creditCard('g2-restore', 'weekly'), startDate: firstOfThisMonth() };
    const path = 'debts/' + card.id;
    await data.set(path, card);
    await page.goto('/#/debt');

    const dialog = await openEdit(page, card.name);
    await dateInput(dialog).fill('');
    await dateInput(dialog).fill(card.startDate);
    await saveEdit(page, dialog, card.name);
    expect(await data.get(path)).toEqual(card);
});

for (const limit of [7000, 0]) {
    test('G3 saves the typed credit limit ' + limit + ' as a number', async ({ page, request }) => {
        await signUp(page, 'replace-limit');
        const data = await financeEmulator(page, request);
        const card = { ...creditCard('g3-' + limit), creditLimit: 5000 };
        const path = 'debts/' + card.id;
        await data.set(path, card);
        await page.goto('/#/debt');

        const dialog = await openEdit(page, card.name);
        await limitInput(dialog).fill(String(limit));
        await saveEdit(page, dialog, card.name);
        expect(await data.get(path)).toEqual({ ...card, creditLimit: limit });
    });
}

test('G3 adding a card with a blank credit limit omits the saved field', async ({ page, request }) => {
    await signUp(page, 'add-blank-limit');
    const data = await financeEmulator(page, request);
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add Debt' });
    await dialog.getByRole('button', { name: /Credit Card/ }).click();
    const name = 'Card g3-added';
    await nameInput(dialog).fill(name);
    await balanceInput(dialog).fill('2000');
    await expect(limitInput(dialog)).toHaveValue('');
    await dialog.getByRole('button', { name: 'Add Credit Card', exact: true }).click();

    await expect(page.getByText(name + ' added successfully!', { exact: true })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    const debts = await data.list('debts');
    expect(debts).toHaveLength(1);
    expect(debts[0]).toMatchObject({ name, balance: 2000, type: 'credit_card' });
    expect(debts[0]).not.toHaveProperty('creditLimit');
});
