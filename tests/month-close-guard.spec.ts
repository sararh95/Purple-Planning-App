import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const confirm = (page: Page) => page.getByRole('button', { name: /Confirm & Close Month$/ });
const closeButton = (page: Page) => page.getByRole('button', { name: /Close Month$|Prepare Month End|Resume Month End/ });
const dateStatus = (page: Page) => page.getByRole('status').filter({ hasText: 'You can close' });
const dateAlert = (page: Page) => page.getByRole('alert').filter({ hasText: 'You can close' });

function monthAt(offset: number) {
    const now = new Date();
    const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const next = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    const label = month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return {
        id: `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`,
        label,
        message: `You can close ${label} from ${next.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}.`,
    };
}

async function seedMonth(page: Page, request: APIRequestContext, offset: number) {
    const month = monthAt(offset);
    await signUp(page, 'month-close-date');
    const data = await financeEmulator(page, request);
    await data.set('budgets/food', { id: 'food', month: month.id, category: 'Food', limit: 50, spent: 0 });
    return { ...month, path: `monthlyClosures/${month.id}`, data };
}

type SeededMonth = Awaited<ReturnType<typeof seedMonth>>;

function recordedAmounts(month: SeededMonth) {
    return { id: month.id, isClosed: true, selectedAction: 'rollover', surplus: 50, totalSpend: 0, totalLimit: 50 };
}

async function seedFinalized(month: SeededMonth) {
    await month.data.set(month.path, { ...recordedAmounts(month), status: 'finalized', effectsVersion: 1, carryAmount: 50 });
}

async function openPlanningMonth(page: Page, direction?: 'Previous' | 'Next') {
    await page.goto('/#/planning');
    if (direction) await page.getByRole('button', { name: `${direction} Month` }).click();
}

async function walkToSummary(page: Page, action: 'rollover' | 'goal' = 'rollover') {
    await closeButton(page).click();
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
        await page.getByRole('button', { name }).click();
    }
    await page.getByRole('button', { name: action === 'goal' ? /Save to Sinking Fund/ : /Rollover Surplus/ }).click();
    if (action === 'goal') {
        await page.locator('select').filter({ has: page.locator('option[value="goal"]') }).selectOption('goal');
    }
    await page.getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await page.getByRole('button', { name: 'Create & Review' }).click();
    await expect(confirm(page)).toBeVisible();
}

async function confirmAndWait(page: Page) {
    await confirm(page).click();
    await expect.poll(async () => await dateAlert(page).isVisible() || page.url().includes('/#/budget?month=')).toBe(true);
}

async function reopen(page: Page, month: SeededMonth) {
    await page.getByRole('button', { name: 'Reopen Month' }).click();
    await expect(page.getByRole('button', { name: 'Resume Month End' })).toBeVisible();
    expect(await month.data.get(month.path)).toMatchObject({ status: 'draft', isClosed: false });
}

test('the current month shows its date sentence', async ({ page, request }) => {
    const month = await seedMonth(page, request, 0);
    await openPlanningMonth(page);
    await expect(closeButton(page)).toBeVisible();
    expect(await dateStatus(page).allTextContents()).toEqual([month.message]);
    await expect(dateStatus(page)).toBeVisible();

    await walkToSummary(page);
    await expect(page.locator('fieldset').getByText(month.message, { exact: true })).toBeVisible();
});

test('Confirm on the current month writes nothing', async ({ page, request }) => {
    const month = await seedMonth(page, request, 0);
    await month.data.set('goals/goal', { id: 'goal', name: 'Closing goal', targetAmount: 1000, savedAmount: 100, type: 'short-term' });
    await openPlanningMonth(page);
    await walkToSummary(page, 'goal');
    await confirmAndWait(page);

    expect(await month.data.get(month.path)).toBeNull();
    expect(await month.data.list('monthCloseCommands')).toEqual([]);
    expect((await month.data.get('goals/goal')).savedAmount).toBe(100);
    expect(await month.data.list('transactions')).toEqual([]);
    await expect(dateAlert(page)).toHaveText(month.message);
    await expect(confirm(page)).toBeEnabled();
});

test('a future month can be prepared and drafted but not closed', async ({ page, request }) => {
    const month = await seedMonth(page, request, 1);
    await month.data.set('goals/goal', { id: 'goal', name: 'Closing goal', targetAmount: 1000, savedAmount: 100, type: 'short-term' });
    await openPlanningMonth(page, 'Next');
    await expect(page.getByRole('button', { name: /Close Month$/ })).toBeEnabled();
    expect(await dateStatus(page).allTextContents()).toEqual([month.message]);
    await expect(dateStatus(page)).toBeVisible();
    await walkToSummary(page, 'goal');
    await expect(page.locator('fieldset').getByText(month.message, { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect.poll(async () => (await month.data.get(month.path))?.status).toBe('draft');
    await confirmAndWait(page);
    expect(await month.data.get(month.path)).toMatchObject({ status: 'draft', isClosed: false });
    expect((await month.data.get('goals/goal')).savedAmount).toBe(100);
    expect(await month.data.list('monthCloseCommands')).toEqual([]);
    await expect(dateAlert(page)).toHaveText(month.message);
});

test('Confirm on a future month without a draft leaves no closure', async ({ page, request }) => {
    const month = await seedMonth(page, request, 1);
    await openPlanningMonth(page, 'Next');
    await walkToSummary(page);
    await confirmAndWait(page);

    expect(await month.data.get(month.path)).toBeNull();
    expect(await month.data.list('monthCloseCommands')).toEqual([]);
    await expect(dateAlert(page)).toHaveText(month.message);
});

test('Save Draft works for the current month', async ({ page, request }) => {
    const month = await seedMonth(page, request, 0);
    await openPlanningMonth(page);
    await walkToSummary(page);
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect.poll(async () => (await month.data.get(month.path))?.status).toBe('draft');
});

test('a past month still closes', async ({ page, request }) => {
    const month = await seedMonth(page, request, -1);
    await openPlanningMonth(page, 'Previous');
    await expect(dateStatus(page)).toHaveCount(0);
    await walkToSummary(page);
    await confirm(page).click();
    await expect.poll(async () => (await month.data.get(month.path))?.status).toBe('finalized');
});

test('a finalized future month can be reviewed and reopened as a draft', async ({ page, request }) => {
    const month = await seedMonth(page, request, 1);
    await seedFinalized(month);
    await openPlanningMonth(page, 'Next');
    await page.getByRole('button', { name: 'Review Closed Month' }).click();
    await expect(page.getByRole('button', { name: 'Update Closure' })).toBeVisible();
    await expect(page.getByText(month.message, { exact: true })).toHaveCount(0);
    await reopen(page, month);

    await walkToSummary(page);
    await confirmAndWait(page);
    expect(await month.data.get(month.path)).toMatchObject({ status: 'draft', isClosed: false });
    await expect(dateAlert(page)).toHaveText(month.message);
});

test('a finalized current month can be reviewed and reopened', async ({ page, request }) => {
    const month = await seedMonth(page, request, 0);
    await seedFinalized(month);
    await openPlanningMonth(page);
    await page.getByRole('button', { name: 'Review Closed Month' }).click();
    await expect(page.getByRole('heading', { name: `Reviewing ${month.label} (Closed)` })).toBeVisible();
    await expect(page.getByText(month.message, { exact: true })).toHaveCount(0);
    await reopen(page, month);
});

test('a finalized current month can be updated with unchanged choices', async ({ page, request }) => {
    const month = await seedMonth(page, request, 0);
    await seedFinalized(month);
    await openPlanningMonth(page);
    await page.getByRole('button', { name: 'Review Closed Month' }).click();
    await page.getByRole('button', { name: 'Update Closure' }).click();
    await expect(page).toHaveURL(/#\/budget\?month=/);

    expect(await month.data.get(month.path)).toMatchObject({ status: 'finalized', carryAmount: 50 });
});

for (const variant of ['statusless', 'draft status'] as const) {
    test(`a legacy closure with ${variant} and isClosed opens in review`, async ({ page, request }) => {
        const month = await seedMonth(page, request, 1);
        const closure = { ...recordedAmounts(month), ...(variant === 'draft status' ? { status: 'draft' } : {}) };
        await month.data.set(month.path, closure);
        await openPlanningMonth(page, 'Next');
        await expect(page.getByRole('button', { name: /Review Closed Month|Close Month$|Resume Month End/ })).toBeVisible();
        const review = page.getByRole('button', { name: 'Review Closed Month' });
        expect(await review.count()).toBe(1);
        await expect(page.getByText(month.message, { exact: true })).toHaveCount(0);
        await review.click();
        await expect(page.getByRole('heading', { name: `Reviewing ${month.label} (Closed)` })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save Draft' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Reopen Month' })).toBeVisible();
        await expect(page.getByText(month.message, { exact: true })).toHaveCount(0);

        await page.getByRole('button', { name: 'Update Closure' }).click();
        await expect(page.getByText('This month is already closed. Reopen it before changing its action.')).toBeVisible();
        expect(await month.data.get(month.path)).toEqual(closure);
        await reopen(page, month);
        expect(await month.data.get(month.path)).toMatchObject({ legacyEffectsUntracked: true });
    });
}
