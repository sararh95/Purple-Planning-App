import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const monthId = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const now = new Date();
const current = monthId(now);
const previous = monthId(new Date(now.getFullYear(), now.getMonth() - 1, 1));
const food = { id: `Food_${current}`, category: 'Food', month: current, limit: 300, type: 'need', spent: 0 };
const globalFood = { id: 'Food_global', category: 'Food', limit: 300, type: 'need', spent: 0 };
const groceries = { ...food, id: `food_${current}`, category: 'Groceries' };
const coffee = { id: 'coffee', type: 'expense', description: 'Coffee', amount: 8, date: `${previous}-10`, category: 'Uncategorized' };
type Finance = Awaited<ReturnType<typeof financeEmulator>>;

const duplicate = (category: string) => `${category} already has a budget this month. Edit that row instead.`;
const occupied = (category: string) => `This name is linked to your ${category} budget this month. Rename or edit ${category} instead.`;
const toast = (page: Page, message: string) => page.getByText(message, { exact: true });

async function activateBudget(data: Finance) {
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'envelope', onboardingCompleted: true });
}

async function addWant(page: Page, category: string) {
    await page.getByRole('button', { name: 'Add Want', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Budget' });
    const name = dialog.getByPlaceholder('e.g., Groceries, Rent, Entertainment');
    const limit = dialog.getByPlaceholder('0.00');
    await name.fill(category);
    await limit.fill('50');
    await dialog.getByRole('button', { name: 'Add Budget', exact: true }).click();
    return { dialog, name, limit };
}

async function expectBudgetRefusal(page: Page, form: Awaited<ReturnType<typeof addWant>>, category: string, message: string) {
    await Promise.race([form.dialog.waitFor({ state: 'hidden' }), toast(page, message).waitFor()]);
    expect.soft(await toast(page, message).isVisible(), message).toBe(true);
    expect.soft(await form.dialog.isVisible(), 'Add Budget stays open').toBe(true);
    if (await form.dialog.isVisible()) {
        await expect(form.name).toHaveValue(category);
        await expect(form.limit).toHaveValue('50');
    }
}

async function pictures(page: Page, testInfo: TestInfo) {
    await page.screenshot({ path: testInfo.outputPath('refusal-1280.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('refusal-390.png'), animations: 'disabled' });
}

for (const [label, category] of [['exact', 'Food'], ['case and spaces', ' food ']]) {
    test(`Add Budget refuses a displayed name (${label}) and preserves the saved row`, async ({ page, request }, testInfo) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await signUp(page, 'budget-duplicate');
        const data = await financeEmulator(page, request);
        await activateBudget(data);
        await data.set(`budgets/${food.id}`, food);
        await page.goto('/#/budget');
        await expect(page.getByText('Food', { exact: true })).toBeVisible();

        const form = await addWant(page, category);
        await expectBudgetRefusal(page, form, category, duplicate('Food'));
        expect(await data.list('budgets'), 'stored Food limit 300 and type need').toEqual([food]);
        if (label === 'exact') await pictures(page, testInfo);
    });
}

test('Add Budget allows the same name in a different month after canceling the refused add', async ({ page, request }) => {
    await signUp(page, 'budget-other-month');
    const data = await financeEmulator(page, request);
    await activateBudget(data);
    await data.set(`budgets/${food.id}`, food);
    await page.goto('/#/budget');
    await expect(page.getByText('Food', { exact: true })).toBeVisible();

    const refused = await addWant(page, 'Food');
    await expectBudgetRefusal(page, refused, 'Food', duplicate('Food'));
    if (await refused.dialog.isVisible()) await refused.dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'chevron_left', exact: true }).click();
    const saved = await addWant(page, 'Food');
    await expect(saved.dialog).toHaveCount(0);
    expect(await data.get(`budgets/food_${previous}`)).toMatchObject({ category: 'Food', month: previous, limit: 50, type: 'want' });
    expect(await data.get(`budgets/${food.id}`)).toEqual(food);
});

test('Add Budget refuses a displayed legacy global and allows that name in a past month', async ({ page, request }) => {
    await signUp(page, 'budget-legacy-global');
    const data = await financeEmulator(page, request);
    await activateBudget(data);
    await data.set(`budgets/${globalFood.id}`, globalFood);
    await page.goto('/#/budget');
    await expect(page.getByText('Food', { exact: true })).toBeVisible();

    const refused = await addWant(page, 'Food');
    await expectBudgetRefusal(page, refused, 'Food', duplicate('Food'));
    expect.soft(await data.list('budgets')).toEqual([globalFood]);
    if (await refused.dialog.isVisible()) await refused.dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'chevron_left', exact: true }).click();
    const saved = await addWant(page, 'Food');
    await expect(saved.dialog).toHaveCount(0);
    expect(await data.get(`budgets/food_${previous}`)).toMatchObject({ category: 'Food', month: previous, limit: 50, type: 'want' });
    expect(await data.get(`budgets/${globalFood.id}`)).toEqual(globalFood);
});

test('Add Budget protects Groceries at the old Food id and gives the displayed name priority', async ({ page, request }) => {
    await signUp(page, 'budget-occupied-id');
    const data = await financeEmulator(page, request);
    await activateBudget(data);
    // Edit Budget disables category changes. Seed the shape a rename leaves behind.
    await data.set(`budgets/${groceries.id}`, groceries);
    await page.goto('/#/budget');
    await expect(page.getByText('Groceries', { exact: true })).toBeVisible();

    const refused = await addWant(page, 'Food');
    await expectBudgetRefusal(page, refused, 'Food', occupied('Groceries'));
    expect(await data.list('budgets')).toEqual([groceries]);
    await refused.dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expectBudgetRefusal(page, await addWant(page, 'Groceries'), 'Groceries', duplicate('Groceries'));
    expect(await data.list('budgets')).toEqual([groceries]);
});

test('Scan for Missing Categories excludes case variants of displayed globals', async ({ page, request }) => {
    await signUp(page, 'budget-scan-global');
    const data = await financeEmulator(page, request);
    await activateBudget(data);
    await data.set(`budgets/${globalFood.id}`, globalFood);
    await data.set('transactions/food', { ...coffee, id: 'food', description: 'Lunch', date: `${current}-01`, category: 'FOOD' });
    await page.goto('/#/budget');
    await expect(page.getByText('Food', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /Scan for Missing Categories/ }).click();
    const message = 'All transaction categories are already in your budget!';
    const dialog = page.getByRole('dialog', { name: 'Import Categories' });
    await expect(dialog.or(toast(page, message))).toBeVisible();
    expect.soft(await toast(page, message).isVisible(), message).toBe(true);
    expect(await dialog.isVisible(), 'scan did not offer FOOD').toBe(false);
    expect(await data.list('budgets')).toMatchObject([{ id: globalFood.id, category: 'Food', limit: 300, type: 'need' }]);
});

test('Import skips a stored global whose name matches a different displayed global', async ({ page, request }) => {
    await signUp(page, 'budget-import-case');
    const data = await financeEmulator(page, request);
    await activateBudget(data);
    const variant = { ...globalFood, id: 'food_global', category: 'food' };
    await data.set(`budgets/${globalFood.id}`, globalFood);
    await data.set(`budgets/${variant.id}`, variant);
    await page.goto('/#/budget');
    await expect(page.getByText('2 categories found', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /\bImport$/ }).click();

    const dialog = page.getByRole('dialog', { name: 'Import Categories' });
    const displayed = await page.locator('main').getByText('Food', { exact: true }).isVisible() ? globalFood : variant;
    await dialog.getByText(displayed.category, { exact: true }).click();
    await dialog.getByRole('button', { name: 'Import 1 Categories' }).click();
    await expect(dialog).toBeVisible();
    await expect.soft(toast(page, duplicate(displayed.category)), duplicate(displayed.category)).toBeVisible();
    expect(await data.list('budgets')).toEqual(expect.arrayContaining([globalFood, variant]));
    expect(await data.list('budgets')).toHaveLength(2);
});

test('Import protects both a displayed global and the renamed budget at its destination', async ({ page, request }) => {
    await signUp(page, 'budget-import-occupied');
    const data = await financeEmulator(page, request);
    await activateBudget(data);
    await data.set(`budgets/${globalFood.id}`, globalFood);
    await data.set(`budgets/${groceries.id}`, groceries);
    await page.goto('/#/budget');
    await expect(page.getByText('Groceries', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /\bImport$/ }).click();

    const dialog = page.getByRole('dialog', { name: 'Import Categories' });
    await dialog.getByRole('button', { name: 'Import 1 Categories' }).click();
    await expect(dialog).toBeVisible();
    expect.soft(await toast(page, occupied('Groceries')).isVisible(), occupied('Groceries')).toBe(true);
    expect(await data.list('budgets')).toEqual(expect.arrayContaining([globalFood, groceries]));
    expect(await data.list('budgets')).toHaveLength(2);
});

for (const { category, name, message } of [
    { category: 'Coffee', name: 'coffee', message: duplicate('Coffee') },
    { category: 'Brew', name: 'Coffee', message: occupied('Brew') },
]) {
    test(`Month End keeps the ${category} budget and the Uncategorized expense`, async ({ page, request }, testInfo) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await signUp(page, 'month-end-no-overwrite');
        const data = await financeEmulator(page, request);
        const existing = { id: `coffee_${previous}`, month: previous, category, limit: 100, type: 'need', spent: 0 };
        await data.set(`budgets/${existing.id}`, existing);
        await data.set('transactions/coffee', coffee);
        await page.goto('/#/planning');
        await page.getByRole('button', { name: 'Previous Month' }).click();
        await page.getByRole('button', { name: /Close Month$/ }).click();

        const row = page.getByText('Coffee', { exact: true }).locator('xpath=../..');
        await row.locator('select').selectOption({ label: '+ Create New Budget' });
        const input = row.getByPlaceholder('Category Name');
        await input.fill(name);
        await row.locator('select').selectOption('want');
        await row.getByPlaceholder('Limit ($)').fill('40');
        const create = row.getByRole('button', { name: 'check', exact: true });
        await create.click();

        const created = toast(page, `Created budget: ${name}`);
        await expect(toast(page, message).or(created)).toBeVisible();
        expect.soft(await toast(page, message).isVisible(), message).toBe(true);
        expect.soft(await created.isVisible(), 'no budget created').toBe(false);
        expect.soft(await input.isVisible(), 'Create form stays open').toBe(true);
        if (await input.isVisible()) {
            await expect(input).toHaveValue(name);
            await expect(row.getByPlaceholder('Limit ($)')).toHaveValue('40');
        }
        expect.soft(await data.list('budgets'), 'stored Month End limit 100 and original category').toEqual([existing]);
        expect((await data.get('transactions/coffee')).category).toBe('Uncategorized');
        if (category === 'Coffee') await pictures(page, testInfo);
    });
}

test('Month End refuses a spaces-only name without saving or recategorizing the expense', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signUp(page, 'month-end-blank-budget');
    const data = await financeEmulator(page, request);
    await data.set('transactions/coffee', coffee);
    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: /Close Month$/ }).click();

    const row = page.getByText('Coffee', { exact: true }).locator('xpath=../..');
    await row.locator('select').selectOption({ label: '+ Create New Budget' });
    const name = row.getByPlaceholder('Category Name');
    await name.fill('   ');
    await row.getByPlaceholder('Limit ($)').fill('40');
    await row.getByRole('button', { name: 'check', exact: true }).click();

    const refusal = toast(page, 'Please enter a name and limit');
    await expect(refusal.or(toast(page, 'Created budget:'))).toBeVisible();
    expect.soft(await refusal.isVisible(), 'Please enter a name and limit').toBe(true);
    expect.soft(await data.list('budgets'), 'no blank-name document').toEqual([]);
    expect((await data.get('transactions/coffee')).category).toBe('Uncategorized');
    await expect(name).toHaveValue('   ');
    await pictures(page, testInfo);
});
