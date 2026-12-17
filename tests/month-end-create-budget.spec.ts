import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const monthId = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const now = new Date();
const month = monthId(new Date(now.getFullYear(), now.getMonth() - 1, 1));
const coffee = { id: 'coffee', type: 'expense', description: 'Coffee', amount: 8, date: `${month}-10`, category: 'Uncategorized' };
const groceries = { id: `groceries_${month}`, category: 'Groceries', month, limit: 100, spent: 0, type: 'need' };
const legacyCoffee = { id: 'Coffee_global', category: 'Coffee', limit: 500, spent: 0, type: 'need' };
const createdToast = 'Created budget: Coffee';
const lockedToast = 'Cannot add budget to a closed month.';

async function openPreviousMonth(page: Page, action: string | RegExp = /Close Month$/) {
    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: action }).click();
}

function backButton(page: Page) {
    return page.getByRole('button', { name: /\bBack$/ });
}

async function fillCoffeeBudget(page: Page) {
    const row = page.getByText('Coffee', { exact: true }).locator('xpath=../..');
    await row.locator('select').selectOption({ label: '+ Create New Budget' });
    const name = row.getByPlaceholder('Category Name');
    await name.fill('Coffee');
    await row.locator('select').selectOption('want');
    await row.getByPlaceholder('Limit ($)').fill('40');
    return { name, create: row.getByRole('button', { name: 'check', exact: true }) };
}

async function showFinancialHealth(page: Page) {
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
        await page.getByRole('button', { name }).click();
    }
    return page.getByText('Monthly Budget Limit', { exact: true }).locator('xpath=following-sibling::div[1]');
}

test('Month End saves Coffee for the closing month and preserves legacy and other-month Coffee rows', async ({ page, request }) => {
    await signUp(page, 'month-end-existing-global');
    const data = await financeEmulator(page, request);
    const otherMonth = monthId(new Date(now.getFullYear(), now.getMonth() - 2, 1));
    const priorCoffee = { ...legacyCoffee, id: `coffee_${otherMonth}`, month: otherMonth, limit: 75 };
    await data.set(`budgets/${legacyCoffee.id}`, legacyCoffee);
    await data.set(`budgets/${priorCoffee.id}`, priorCoffee);
    await data.set('transactions/coffee', coffee);

    await openPreviousMonth(page);
    await (await fillCoffeeBudget(page)).create.click();
    await expect(page.getByText(createdToast, { exact: true })).toBeVisible();

    const legacyAfter = await data.get(`budgets/${legacyCoffee.id}`);
    const closingCoffee = (await data.list('budgets')).find(row => row.category === 'Coffee' && row.month === month);
    console.log(`BU-9 legacy limit ${legacyAfter?.limit}, type ${legacyAfter?.type}, month ${legacyAfter?.month}; closing Coffee ${closingCoffee?.id}`);
    expect.soft(legacyAfter, 'legacy Coffee with no month').toEqual(legacyCoffee);
    expect.soft(closingCoffee, 'closing-month Coffee document').toMatchObject({ id: `coffee_${month}`, limit: 40, type: 'want' });
    expect(await data.get(`budgets/${priorCoffee.id}`), 'other-month Coffee document').toEqual(priorCoffee);
});

test('Month End creates no shared Coffee row when there was no legacy Coffee budget', async ({ page, request }) => {
    await signUp(page, 'month-end-new-category');
    const data = await financeEmulator(page, request);
    await data.set('transactions/coffee', coffee);

    await openPreviousMonth(page);
    await (await fillCoffeeBudget(page)).create.click();
    await expect(page.getByText(createdToast, { exact: true })).toBeVisible();

    const rows = (await data.list('budgets')).filter(row => row.category === 'Coffee');
    console.log(`BU-9 new Coffee ids ${rows.map(row => row.id).join(', ')}`);
    expect.soft(rows.filter(row => !row.month), 'shared Coffee budgets').toEqual([]);
    expect(rows).toMatchObject([{ id: `coffee_${month}`, month, limit: 40, type: 'want' }]);
});

test('Month End Financial Health increases the closing-month budget limit by $40', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signUp(page, 'month-end-financial-health');
    const data = await financeEmulator(page, request);
    await data.set(`budgets/${groceries.id}`, groceries);
    await data.set('transactions/coffee', { ...coffee, category: 'Other' });

    await openPreviousMonth(page);
    const before = await (await showFinancialHealth(page)).innerText();
    expect(before).toBe('$100.00');
    for (let step = 0; step < 3; step++) await backButton(page).click();

    const { name, create } = await fillCoffeeBudget(page);
    await page.screenshot({ path: testInfo.outputPath('create-1280.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    const nameBox = await name.boundingBox();
    const createBox = await create.boundingBox();
    console.log(`BU-9 390px Create Budget bounds: name ${nameBox?.x}–${nameBox && nameBox.x + nameBox.width}, Create ${createBox?.x}–${createBox && createBox.x + createBox.width}`);
    await page.screenshot({ path: testInfo.outputPath('create-390.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 900 });

    await create.click();
    await expect(page.getByText(createdToast, { exact: true })).toBeVisible();
    const after = await (await showFinancialHealth(page)).innerText();
    console.log(`BU-9 Financial Health Monthly Budget Limit ${before} -> ${after}`);
    expect.soft(after).toBe('$140.00');
    const closingCoffee = (await data.list('budgets')).find(row => row.category === 'Coffee' && row.month === month);
    expect(closingCoffee).toMatchObject({ id: `coffee_${month}`, limit: 40 });

    await page.screenshot({ path: testInfo.outputPath('financial-health-1280.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('financial-health-390.png'), animations: 'disabled' });
});

test('Month End refuses to create a budget in a finalized month and leaves its transaction untouched', async ({ page, request }) => {
    await signUp(page, 'month-end-locked-budget');
    const data = await financeEmulator(page, request);
    await data.set(`budgets/${groceries.id}`, groceries);
    await data.set('transactions/coffee', coffee);
    await data.set(`monthlyClosures/${month}`, { id: month, status: 'finalized', isClosed: true, totalLimit: 100, totalSpend: 8, surplus: 92 });
    const budgetsBefore = await data.list('budgets');
    const transactionBefore = await data.get('transactions/coffee');

    await openPreviousMonth(page, 'Review Closed Month');
    await expect(page.getByRole('button', { name: /Reopen Month/ })).toBeVisible();
    for (let step = 0; step < 5; step++) await backButton(page).click();
    await (await fillCoffeeBudget(page)).create.click();

    const result = page.getByText(lockedToast, { exact: true }).or(page.getByText(createdToast, { exact: true }));
    await expect(result).toBeVisible();
    const message = await result.innerText();
    const budgetsAfter = await data.list('budgets');
    const transactionAfter = await data.get('transactions/coffee');
    console.log(`BU-9 finalized month: ${message}; budget ids ${budgetsAfter.map(row => row.id).join(', ')}; transaction category ${transactionAfter.category}`);
    expect.soft(message).toBe(lockedToast);
    expect.soft(budgetsAfter).toEqual(budgetsBefore);
    expect(transactionAfter).toEqual(transactionBefore);
});
