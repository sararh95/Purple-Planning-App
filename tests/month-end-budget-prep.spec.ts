import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const now = new Date();
const previousDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const monthId = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const previous = monthId(previousDate);
const next = monthId(now);
const earlier = monthId(new Date(now.getFullYear(), now.getMonth() - 2, 1));
const lastDay = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
const previousName = previousDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const closurePath = `monthlyClosures/${previous}`;

test.use({ viewport: { width: 390, height: 844 } });

type FinanceData = Awaited<ReturnType<typeof financeEmulator>>;
const budget = (id: string, category: string, limit: number, month = previous) => ({
    id, category, limit, month, spent: 0, type: 'need' as const,
});
const expense = (id: string, amount: number, category = 'Food', date = `${previous}-10`) => ({
    id, amount, category, date, description: 'Purchase', type: 'expense' as const,
});
const source = (type: 'salary' | 'reimbursement') => ({
    id: 'source', name: 'Work payment', type, expectedMonthly: 0, receivedThisMonth: 0,
    frequency: 'one-time',
});
const wizard = (page: Page) => page.locator('fieldset').filter({
    has: page.getByRole('heading', { name: new RegExp(previousName) }),
});
const wizardButton = (page: Page, name: RegExp) => wizard(page).getByRole('button', { name });
const cardLabel = (page: Page, category: string) => wizard(page).getByText(category, { exact: true });
const card = (page: Page, category: string) => cardLabel(page, category).locator('../../..');
const keep = (page: Page, category: string) => card(page, category).getByRole('button', { name: /Keep \$/ });
const update = (page: Page, category: string) => card(page, category).getByRole('button', { name: /Update to \$/ });
const custom = (page: Page, category: string) => card(page, category).getByTitle('Custom Amount', { exact: true });
const customInput = (page: Page, category: string) => card(page, category).getByPlaceholder('0.00', { exact: true });
const dollars = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function seed(page: Page, request: APIRequestContext) {
    await signUp(page, 'month-end-budget-prep');
    return financeEmulator(page, request);
}

async function budgetRow(data: FinanceData, id: string, category: string, limit: number, month = previous) {
    await data.set(`budgets/${id}`, budget(id, category, limit, month));
}

async function expenseRow(data: FinanceData, id: string, amount: number, category = 'Food', date?: string) {
    await data.set(`transactions/${id}`, expense(id, amount, category, date));
}

async function openHealth(page: Page) {
    await page.goto('/#/planning');
    await page.getByRole('button', { name: /^Previous Month$/ }).click();
    await page.getByRole('button', { name: /Close Month$|Prepare Month End|Resume Month End/ }).click();
    for (const name of [/Next: Income Audit/, /Next: Check Cards/, /Next: Financial Health/]) {
        await wizardButton(page, name).click();
    }
    await expect(wizard(page).getByRole('heading', { name: 'Action Plan' })).toBeVisible();
}

async function openPrep(page: Page) {
    await wizardButton(page, /Next: Prepare Budgets/).click();
    await expect(wizard(page).getByText('AI Budget Prep')).toBeVisible();
}

async function review(page: Page) {
    await wizardButton(page, /Create & Review/).click();
    await expect(wizardButton(page, /Confirm & Close Month/)).toBeVisible();
}

async function back(page: Page) {
    await wizardButton(page, /Back$/).click();
}

async function remainder(page: Page, amount: number) {
    await expect(wizard(page).getByText(/left \(income less spending\)\. Confirm the amount/)).toContainText(dollars(amount));
}

async function cardPreview(page: Page, category: string, reason: string, status: string) {
    const label = cardLabel(page, category);
    await expect(label).toBeVisible();
    expect(await label.locator('xpath=following-sibling::div').textContent(), `${category} reason`).toBe(reason);
    expect(await label.locator('xpath=../../div[2]').textContent(), `${category} status`).toBe(status);
}

async function overBudget(page: Page, category: string, spent: number, percent: number, limit: number, selected = false) {
    await cardPreview(page, category, `You spent ${spent} this month (${percent}% of limit).`, 'over budget');
    const button = update(page, category);
    expect(await button.count(), `${category} offers Update`).toBe(1);
    expect(await button.getByText(/^Update to /).textContent(), `${category} Update amount`).toBe(`Update to ${dollars(limit)}`);
    expect(await button.getByText('verified', { exact: true }).count(), `${category} Update selection`).toBe(selected ? 1 : 0);
}

async function kept(page: Page, category: string, limit: number) {
    await expect(cardLabel(page, category)).toBeVisible();
    const button = keep(page, category);
    expect(await button.getByText(/^Keep /).textContent(), `${category} Keep amount`).toBe(`Keep ${dollars(limit)}`);
    expect(await button.getByText('check_circle', { exact: true }).count(), `${category} Keep selection`).toBe(1);
}

async function enterCustom(page: Page, category: string, amount: string) {
    await custom(page, category).click();
    const input = customInput(page, category);
    await input.fill(amount);
    await input.press('Enter');
}

async function nextBudgets(data: FinanceData) {
    return (await data.list('budgets')).filter(row => row.month === next);
}

async function copied(data: FinanceData, category: string, limit: number) {
    const rows = (await nextBudgets(data)).filter(row => row.category === category);
    expect(rows).toEqual([expect.objectContaining({ id: expect.any(String), category, limit, month: next })]);
    const saved = await data.get(`budgets/${rows[0].id}`);
    expect(saved).toMatchObject({ category, limit, month: next });
    return { id: rows[0].id as string, saved };
}

async function expectSameCopy(data: FinanceData, category: string, limit: number, original: Awaited<ReturnType<typeof copied>>) {
    expect(await copied(data, category, limit)).toEqual(original);
}

async function seedFoodAndBuffer(data: FinanceData) {
    await budgetRow(data, 'food', 'Food', 200);
    await budgetRow(data, 'buffer', 'Buffer', 1000);
    await data.set('transactions/income', {
        id: 'income', amount: 1200, category: 'Salary', date: `${previous}-05`, description: 'Paycheck', type: 'income',
    });
    await expenseRow(data, 'food-spend', 240);
}

async function editFood(data: FinanceData) {
    await expenseRow(data, 'food-spend', 360);
    await budgetRow(data, 'food', 'Food', 250);
}

test('R1 Summary Back recomputes both spending and percentage from the edited closing rows', async ({ page, request }, info) => {
    const data = await seed(page, request);
    await seedFoodAndBuffer(data);
    await openHealth(page);
    await openPrep(page);
    await overBudget(page, 'Food', 240, 120, 240);
    await kept(page, 'Food', 200);
    await kept(page, 'Buffer', 1000);
    await review(page);
    await remainder(page, 960);
    const food = await copied(data, 'Food', 200);

    await editFood(data);
    await waitForBudgetSnapshot(page, data.uid, 'food', 250);
    await remainder(page, 840);
    await back(page);
    await overBudget(page, 'Food', 360, 144, 360);
    await kept(page, 'Food', 250);
    await expect(card(page, 'Food')).not.toContainText('You spent 240');
    await expect(card(page, 'Food')).not.toContainText('Update to $240.00');
    await expectSameCopy(data, 'Food', 200, food);
    await card(page, 'Food').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('refreshed-budget-prep-390.png'), animations: 'disabled' });
});

test('R2 Food includes case and surrounding whitespace variants under its saved name', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'food', 'Food', 250);
    await expenseRow(data, 'mixed-case', 200, 'fOoD');
    await expenseRow(data, 'padded', 200, ' fOoD ');
    await openHealth(page);
    await openPrep(page);
    await overBudget(page, 'Food', 400, 160, 400);
    await kept(page, 'Food', 250);
});

test('R3a saves a single next-month limit based on spending net of a linked reimbursement', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'food', 'Food', 250);
    await expenseRow(data, 'food-spend', 400);
    await data.set('incomeSources/source', source('reimbursement'));
    await data.set('transactions/refund', { ...expense('refund', 100), type: 'income', sourceId: 'source' });
    await openHealth(page);
    await openPrep(page);
    await overBudget(page, 'Food', 300, 120, 300);
    await kept(page, 'Food', 250);
    await update(page, 'Food').click();
    await overBudget(page, 'Food', 300, 120, 300, true);
    await review(page);
    const food = await copied(data, 'Food', 300);
    await page.reload();
    await page.getByRole('button', { name: /^Previous Month$/ }).waitFor();
    await expectSameCopy(data, 'Food', 300, food);
});

for (const { id, name, type, amount } of [
    { id: 'R3b', name: 'ordinary income', type: 'income', amount: 60 },
    { id: 'R3c', name: 'a transfer', type: 'transfer', amount: 70 },
]) {
    test(`${id} Food spending excludes ${name}`, async ({ page, request }) => {
        const data = await seed(page, request);
        await budgetRow(data, 'food', 'Food', 250);
        await expenseRow(data, 'food-spend', 400);
        if (type === 'income') await data.set('incomeSources/source', source('salary'));
        await data.set('transactions/other', {
            ...expense('other', amount), type, ...(type === 'income' ? { sourceId: 'source' } : {}),
        });
        await openHealth(page);
        await openPrep(page);
        await overBudget(page, 'Food', 400, 160, 400);
        await kept(page, 'Food', 250);
    });
}

test('R5a keeps a still-offered Update selected and falls back to Keep when Update disappears', async ({ page, request }) => {
    const data = await seed(page, request);
    await seedFoodAndBuffer(data);
    await budgetRow(data, 'fuel', 'Fuel', 200);
    await expenseRow(data, 'fuel-spend', 260, 'Fuel');
    await openHealth(page);
    await openPrep(page);
    await update(page, 'Food').click();
    await update(page, 'Fuel').click();
    await overBudget(page, 'Food', 240, 120, 240, true);
    await overBudget(page, 'Fuel', 260, 130, 260, true);
    await review(page);
    await remainder(page, 700);
    const food = await copied(data, 'Food', 240);
    const fuel = await copied(data, 'Fuel', 260);
    expect(await data.get(closurePath)).toBeNull();

    await expenseRow(data, 'food-spend', 360);
    await expenseRow(data, 'fuel-spend', 200, 'Fuel');
    await remainder(page, 640);
    await back(page);
    await overBudget(page, 'Food', 360, 180, 360, true);
    await cardPreview(page, 'Fuel', 'On track.', 'on track');
    await kept(page, 'Fuel', 200);
    await expect(update(page, 'Fuel')).toHaveCount(0);
    await review(page);
    await expectSameCopy(data, 'Food', 240, food);
    await expectSameCopy(data, 'Fuel', 260, fuel);
    expect(await data.get(closurePath)).toBeNull();
});

test('R5b retains Custom text and zero, and clears a removed category even if it returns', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'home', 'Home', 1000);
    await budgetRow(data, 'phone', 'Phone', 80);
    await budgetRow(data, 'archive', 'Archive', 90);
    await openHealth(page);
    await openPrep(page);
    await enterCustom(page, 'Home', '375.50');
    await enterCustom(page, 'Phone', '0.00');
    await enterCustom(page, 'Archive', '18.75');
    await review(page);
    const home = await copied(data, 'Home', 375.50);
    const phone = await copied(data, 'Phone', 0);
    const archive = await copied(data, 'Archive', 18.75);

    await budgetRow(data, 'home', 'Home', 900);
    await budgetRow(data, 'phone', 'Phone', 100);
    await data.remove('budgets/archive');
    await budgetRow(data, 'travel', 'Travel', 140);
    await waitForBudgetSnapshot(page, data.uid, 'travel', 140);
    await back(page);
    for (const [category, text, value] of [['Home', '375.50', '$375.50'], ['Phone', '0.00', '$0.00']]) {
        await expect(custom(page, category)).toHaveText(value);
        await custom(page, category).click();
        await expect(customInput(page, category)).toHaveValue(text);
        await customInput(page, category).press('Enter');
    }
    expect(await card(page, 'Travel').count(), 'Travel is added to the refreshed preview').toBe(1);
    await kept(page, 'Travel', 140);
    await expect(card(page, 'Archive')).toHaveCount(0);
    await review(page);
    await copied(data, 'Travel', 140);
    await expectSameCopy(data, 'Home', 375.50, home);
    await expectSameCopy(data, 'Phone', 0, phone);
    await expectSameCopy(data, 'Archive', 18.75, archive);

    await budgetRow(data, 'archive', 'Archive', 125);
    await waitForBudgetSnapshot(page, data.uid, 'archive', 125);
    await back(page);
    await kept(page, 'Archive', 125);
    await custom(page, 'Archive').click();
    await expect(customInput(page, 'Archive')).toHaveValue('125');
    await expectSameCopy(data, 'Archive', 18.75, archive);
});

test('R6 Keep, Update visibility and fresh Custom use the same closing row as the reason', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'a-food-next', 'Food', 300, next);
    await budgetRow(data, 'z-food-closing', 'Food', 250);
    await expenseRow(data, 'food-spend', 300);
    await openHealth(page);
    await openPrep(page);
    await cardPreview(page, 'Food', 'You spent 300 this month (120% of limit).', 'over budget');
    await kept(page, 'Food', 250);
    await expect(update(page, 'Food')).toHaveAccessibleName('Update to $300.00');
    await custom(page, 'Food').click();
    await expect(customInput(page, 'Food')).toHaveValue('250');
});

test('R7 Summary Back uses the changed reimbursement source on its first click', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'food', 'Food', 250);
    await expenseRow(data, 'food-spend', 400);
    await data.set('incomeSources/source', source('salary'));
    await data.set('transactions/refund', { ...expense('refund', 100), type: 'income', sourceId: 'source' });
    await openHealth(page);
    await openPrep(page);
    await overBudget(page, 'Food', 400, 160, 400);
    await kept(page, 'Food', 250);
    await review(page);
    const food = await copied(data, 'Food', 250);

    await data.set('incomeSources/source', source('reimbursement'));
    await page.evaluate(async (uid) => {
        const appModule = '/src/config/firebase.ts';
        const firestoreModule = performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/firebase_firestore.js'))?.name;
        if (!firestoreModule) throw new Error('The browser has not loaded the app Firestore module');
        const { db } = await import(/* @vite-ignore */ appModule);
        const { collection, onSnapshot, query }: typeof import('firebase/firestore') =
            await import(/* @vite-ignore */ firestoreModule);
        const sources = query(collection(db, 'users', uid, 'incomeSources'));
        await new Promise<void>((resolve, reject) => {
            const unsubscribe = onSnapshot(sources, { includeMetadataChanges: true }, snapshot => {
                if (snapshot.docs.find(doc => doc.id === 'source')?.data().type === 'reimbursement') {
                    unsubscribe();
                    resolve();
                }
            }, reject);
        });
    }, data.uid);
    await back(page);
    await overBudget(page, 'Food', 300, 120, 300);
    await expectSameCopy(data, 'Food', 250, food);
});

test('G1 Financial Health re-entry refreshes the preview, resets Keep and writes nothing', async ({ page, request }) => {
    const data = await seed(page, request);
    await seedFoodAndBuffer(data);
    await openHealth(page);
    await openPrep(page);
    await update(page, 'Food').click();
    await overBudget(page, 'Food', 240, 120, 240, true);
    await back(page);
    await editFood(data);
    await expect(wizard(page).getByText(/^Budget limits /)).toContainText('Budget limits $1,250.00, under by $890.00');
    await expect(wizard(page).getByText('Total Spend', { exact: true }).locator('..')).toContainText('$360.00');
    await openPrep(page);
    await overBudget(page, 'Food', 360, 144, 360);
    await kept(page, 'Food', 250);
    await back(page);
    expect(await nextBudgets(data)).toEqual([]);
    expect(await data.get(closurePath)).toBeNull();
});

test('G2 includes both closing-month endpoints and ignores other months and descriptions', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'food', 'Food', 250);
    await expenseRow(data, 'first', 200, 'Food', `${previous}-01`);
    await expenseRow(data, 'last', 200, 'Food', `${previous}-${lastDay}`);
    await expenseRow(data, 'earlier', 500, 'Food', `${earlier}-01`);
    await expenseRow(data, 'next', 600, 'Food', `${next}-01`);
    await data.set('transactions/description', { ...expense('description', 800, 'Other'), description: 'Food' });
    await openHealth(page);
    await openPrep(page);
    await overBudget(page, 'Food', 400, 160, 400);
    await kept(page, 'Food', 250);
});

test('G3 repeats Create & Review without changing any field of an existing next-month budget', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'food', 'Food', 250);
    await data.set('budgets/existing-food', { ...budget('existing-food', 'Food', 275, next), color: 'purple', dueDate: 15 });
    const original = await copied(data, 'Food', 275);
    expect(original.id).toBe('existing-food');
    await openHealth(page);
    await openPrep(page);
    await enterCustom(page, 'Food', '310');
    await expect(custom(page, 'Food')).toHaveText('$310.00');
    await review(page);
    await expectSameCopy(data, 'Food', 275, original);
    await back(page);
    await enterCustom(page, 'Food', '320');
    await expect(custom(page, 'Food')).toHaveText('$320.00');
    await review(page);
    await expectSameCopy(data, 'Food', 275, original);
    expect(await data.get(closurePath)).toBeNull();
});

test('G5 past-month preview includes undated categories while copying only eligible dated budgets', async ({ page, request }) => {
    const data = await seed(page, request);
    await budgetRow(data, 'a-dated-food', 'Food', 250);
    const { month: _omitted, ...undatedFood } = budget('legacy-food', 'Food', 900);
    const { month: _legacyMonth, ...undatedLegacy } = budget('legacy-other', 'Legacy', 120);
    await data.set('budgets/legacy-food', undatedFood);
    await data.set('budgets/legacy-other', undatedLegacy);
    await openHealth(page);
    await openPrep(page);
    await expect(card(page, 'Food')).toHaveCount(1);
    await kept(page, 'Food', 250);
    await kept(page, 'Legacy', 120);
    await review(page);
    await copied(data, 'Food', 250);
    expect((await nextBudgets(data)).map(row => row.category)).toEqual(['Food']);
});

async function waitForBudgetSnapshot(page: Page, uid: string, id: string, limit: number | null) {
    await page.evaluate(async ({ uid, id, limit }) => {
        const appModule = '/src/config/firebase.ts';
        const firestoreModule = performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/firebase_firestore.js'))?.name;
        if (!firestoreModule) throw new Error('The browser has not loaded the app Firestore module');
        const { db } = await import(/* @vite-ignore */ appModule);
        const { collection, onSnapshot, query }: typeof import('firebase/firestore') =
            await import(/* @vite-ignore */ firestoreModule);
        const budgets = query(collection(db, 'users', uid, 'budgets'));
        await new Promise<void>((resolve, reject) => {
            const unsubscribe = onSnapshot(budgets, { includeMetadataChanges: true }, snapshot => {
                const observedLimit = snapshot.docs.find(doc => doc.id === id)?.data().limit ?? null;
                if (observedLimit === limit) {
                    unsubscribe();
                    resolve();
                }
            }, reject);
        });
    }, { uid, id, limit });
}

test('P1 revalidates a Keep limit edited while Budget Prep stays open before copying it', async ({ page, request }, info) => {
    const data = await seed(page, request);
    await budgetRow(data, 'food', 'Food', 200);
    await openHealth(page);
    await openPrep(page);
    await kept(page, 'Food', 200);

    await budgetRow(data, 'food', 'Food', 250);
    // Observe delivery through the original page's Firestore query, with Prep still mounted.
    await waitForBudgetSnapshot(page, data.uid, 'food', 250);

    await wizardButton(page, /Create & Review/).click();
    const refreshed = card(page, 'Food').getByRole('button', { name: /Keep \$250\.00/ });
    await expect(refreshed.or(wizardButton(page, /Confirm & Close Month/))).toBeVisible();
    const copies = await nextBudgets(data);
    expect(copies.length, `A new limit must be shown before it is copied. Copied limits: ${copies.map(row => row.limit).join(', ')}`).toBe(0);
    await kept(page, 'Food', 250);
    await page.screenshot({ path: info.outputPath('revalidated-keep-390.png'), animations: 'disabled' });
    await review(page);
    await copied(data, 'Food', 250);
    expect(await data.get(closurePath)).toBeNull();
});

async function openDuplicateFood(page: Page, request: APIRequestContext) {
    const data = await seed(page, request);
    await budgetRow(data, 'a-food', 'Food', 250);
    await budgetRow(data, 'z-food', 'Food', 100);
    await expenseRow(data, 'food-spend', 180);
    await openHealth(page);
    await openPrep(page);
    const cards = card(page, 'Food');
    await expect(cards).toHaveCount(2);
    const first = cards.filter({ has: page.getByRole('button', { name: /Keep \$250\.00/ }) });
    const second = cards.filter({ has: page.getByRole('button', { name: /Keep \$100\.00/ }) });
    await expect(first.getByText('On track.', { exact: true })).toBeVisible();
    await expect(second.getByText('You spent 180 this month (180% of limit).', { exact: true })).toBeVisible();
    return { data, first, second };
}

test('P2a duplicate closing cards keep independent Update choices and Custom editors', async ({ page, request }) => {
    const { data, first, second } = await openDuplicateFood(page, request);
    const secondUpdate = second.getByRole('button', { name: /Update to \$180\.00/ });
    await secondUpdate.click();
    expect(await first.getByText('check_circle', { exact: true }).count(), 'The first Food card still selects Keep').toBe(1);
    await expect(secondUpdate).toHaveAccessibleName('verified Update to $180.00');

    await first.getByTitle('Custom Amount', { exact: true }).click();
    const firstInput = first.getByPlaceholder('0.00', { exact: true });
    await expect(firstInput).toHaveValue('250');
    expect(await second.getByPlaceholder('0.00', { exact: true }).count(), 'Only the first Food editor opens').toBe(0);
    await firstInput.fill('235.50');
    await firstInput.press('Enter');

    await second.getByTitle('Custom Amount', { exact: true }).click();
    const secondInput = second.getByPlaceholder('0.00', { exact: true });
    await expect(secondInput).toHaveValue('100');
    await secondInput.fill('165.00');
    await secondInput.press('Enter');
    await expect(first.getByTitle('Custom Amount', { exact: true })).toHaveText('$235.50');
    await expect(second.getByTitle('Custom Amount', { exact: true })).toHaveText('$165.00');
    await secondUpdate.click();
    await review(page);
    const rows = await nextBudgets(data);
    expect(rows.filter(row => row.category === 'Food').map(row => row.limit).join(', '), 'Copy uses the eligible first row’s Custom choice').toBe('235.5');
    await copied(data, 'Food', 235.50);
    expect(await data.get(closurePath)).toBeNull();
});

test('P2b revalidates when deleting a duplicate makes a different closing row eligible to copy', async ({ page, request }) => {
    const { data, second } = await openDuplicateFood(page, request);
    await second.getByRole('button', { name: /Update to \$180\.00/ }).click();
    await data.remove('budgets/a-food');
    await waitForBudgetSnapshot(page, data.uid, 'a-food', null);
    await wizardButton(page, /Create & Review/).click();
    const refreshed = wizard(page).getByText('Food', { exact: true });
    const summary = wizardButton(page, /Confirm & Close Month/);
    await expect.poll(async () => await refreshed.count() === 1 || await summary.isVisible()).toBe(true);
    const copies = await nextBudgets(data);
    expect(copies.length, `The new eligible row must be shown before copying. Copied limits: ${copies.map(row => row.limit).join(', ')}`).toBe(0);
    await overBudget(page, 'Food', 180, 180, 180, true);
    await review(page);
    await copied(data, 'Food', 180);
    expect(await data.get(closurePath)).toBeNull();
});
