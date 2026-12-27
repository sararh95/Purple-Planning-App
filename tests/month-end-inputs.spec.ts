import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const now = new Date();
const previousDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const monthId = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const previous = monthId(previousDate);
const next = monthId(now);
const previousName = previousDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const closurePath = `monthlyClosures/${previous}`;
const category = 'Month End Dining';
const actionRequired = 'Choose what to do with the leftover money first.';
const customProblem = 'Enter a number of 0 or more.';

test.use({ viewport: { width: 390, height: 844 } });

async function seed(page: Page, request: APIRequestContext, pendingBill = false) {
    await signUp(page, 'month-end-inputs');
    const data = await financeEmulator(page, request);
    await data.set('budgets/dining', { id: 'dining', category, month: previous, limit: 500, spent: 0, type: 'want' });
    await data.set('transactions/paycheck', {
        id: 'paycheck', date: `${previous}-05`, amount: 500, type: 'income', category: 'Salary', description: 'Paycheck',
    });
    await data.set('transactions/dinner', {
        id: 'dinner', date: `${previous}-10`, amount: 200, type: 'expense', category, description: 'Dinner',
    });
    await data.set('goals/trip', { id: 'trip', name: 'Trip', targetAmount: 1000, savedAmount: 100, type: 'short-term' });
    if (pendingBill) {
        await data.set('subscriptions/internet', {
            id: 'internet', name: 'Internet', category: 'Utilities', cost: 40, renewalDate: `${previous}-20`,
            renewalType: 'Manual', frequency: 'Monthly', logoColor: '', logoText: '', logoBg: '', usage: 'High',
        });
    }
    return data;
}

type FinanceData = Awaited<ReturnType<typeof seed>>;

const button = (page: Page, name: RegExp) => page.getByRole('button', { name });
const wizard = (page: Page) => page.locator('fieldset').filter({ has: page.getByRole('heading', { name: new RegExp(previousName) }) });
const pencil = (page: Page) => wizard(page).getByTitle('Custom Amount', { exact: true });
const customBox = (page: Page) => wizard(page).getByPlaceholder('0.00', { exact: true });
const amountBox = (page: Page) => wizard(page).locator('input');
const confirm = (page: Page) => button(page, /Confirm & Close Month/);
const nextLimits = async (data: FinanceData) =>
    (await data.list('budgets')).filter(row => row.month === next && row.category === category).map(row => row.limit);

async function openHealth(page: Page) {
    await page.goto('/#/planning');
    await button(page, /^Previous Month$/).click();
    await button(page, /Close Month$|Prepare Month End|Resume Month End/).click();
    await expect(wizard(page)).toBeVisible();
    for (const name of [/Next: Income Audit/, /Next: Check Cards/, /Next: Financial Health/]) {
        await button(page, name).click();
    }
    await expect(wizard(page).getByRole('heading', { name: 'Action Plan' })).toBeVisible();
}

async function openBudgetPrep(page: Page) {
    await button(page, /Next: Prepare Budgets/).click();
    await expect(wizard(page).getByText(category, { exact: true })).toBeVisible();
    await expect(pencil(page), 'The seeded category has a Custom Amount pencil').toBeVisible();
}

async function review(page: Page) {
    await button(page, /Create & Review/).click();
    await expect(confirm(page)).toBeVisible();
}

async function backToHealth(page: Page) {
    await button(page, /Back$/).click();
    await expect(wizard(page).getByText('AI Budget Prep')).toBeVisible();
    await button(page, /Back$/).click();
}

async function finalized(data: FinanceData) {
    await expect.poll(async () => (await data.get(closurePath))?.status).toBe('finalized');
    return data.get(closurePath);
}

async function pictures(page: Page, info: TestInfo, name: string) {
    const phone = page.viewportSize()!;
    await page.screenshot({ path: info.outputPath(`${name}-390.png`), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: info.outputPath(`${name}-1280.png`), animations: 'disabled' });
    await page.setViewportSize(phone);
}

test('BU-5 shows a close reason and writes no closure if no action was picked', async ({ page, request }, info) => {
    const data = await seed(page, request);
    await openHealth(page);
    await openBudgetPrep(page);
    await review(page);
    const reason = wizard(page).getByRole('alert').filter({ hasText: actionRequired });
    expect(await reason.isVisible()).toBe(false);
    await confirm(page).click();
    expect(await reason.isVisible(), 'Confirm shows the missing-action sentence').toBe(true);
    expect(await data.get(closurePath)).toBeNull();
    await pictures(page, info, 'summary');
});

test('BU-5 shows a close reason and writes no closure if no goal was picked', async ({ page, request }) => {
    const data = await seed(page, request);
    await openHealth(page);
    await button(page, /Save to Sinking Fund/).click();
    await openBudgetPrep(page);
    await review(page);
    await confirm(page).click();
    expect(await wizard(page).getByRole('alert').filter({ hasText: 'Choose a goal for this money.' }).isVisible(),
        'Confirm shows the missing-goal sentence').toBe(true);
    expect(await data.get(closurePath)).toBeNull();
});

test('BU-6 clearing Adjust Reality restores the calculated amount throughout the wizard', async ({ page, request }) => {
    const data = await seed(page, request, true);
    await openHealth(page);
    await button(page, /Adjust Reality/).click();
    await amountBox(page).fill('');
    expect(await button(page, /Rollover Surplus/).isVisible(),
        'The Action Plan still offers positive-amount actions after clearing').toBe(true);
    await expect(amountBox(page)).toHaveValue('');
    await expect(wizard(page).getByText('Projected End of Month').locator('xpath=following-sibling::div[1]')).toHaveText('+$260.00');
    await button(page, /^check$/).click();
    await expect(button(page, /Adjust Reality/)).toBeVisible();
    await button(page, /Rollover Surplus/).click();
    await openBudgetPrep(page);
    await review(page);
    await expect(wizard(page).getByText(/left \(income less spending\)\. Confirm the amount/)).toContainText('$300.00');
    await expect(wizard(page)).not.toContainText('$NaN');
    await confirm(page).click();
    expect(await finalized(data)).toMatchObject({ surplus: 300, carryAmount: 300 });
});

for (const value of [-25, 0]) {
    test(`BU-6 saves Adjust Reality ${value} after going back from Summary`, async ({ page, request }, info) => {
        const data = await seed(page, request);
        await openHealth(page);
        await button(page, /Adjust Reality/).click();
        await amountBox(page).fill(String(value));
        if (value < 0) {
            await expect(button(page, /Cover from Savings/)).toBeVisible();
            await pictures(page, info, 'adjust-reality');
        }
        await button(page, /^check$/).click();
        await button(page, value < 0 ? /Deduct from Next Month/ : /Rollover Surplus/).click();
        await openBudgetPrep(page);
        await review(page);
        await backToHealth(page);
        await button(page, /Edit Adjustment/).click();
        await expect(amountBox(page)).toHaveValue(String(value));
        await button(page, /^check$/).click();
        await openBudgetPrep(page);
        await review(page);
        await confirm(page).click();
        expect(await finalized(data)).toMatchObject({ adjustedSurplus: value, surplus: value, carryAmount: value });
    });
}

for (const exit of ['blur', 'Enter'] as const) {
    const finish = (page: Page) => exit === 'blur'
        ? wizard(page).getByText('AI Budget Prep').click()
        : customBox(page).press('Enter');

    test(`BU-6 Custom 0 via ${exit} survives reopening and saves a zero limit`, async ({ page, request }, info) => {
        const data = await seed(page, request);
        await openHealth(page);
        await openBudgetPrep(page);
        await pencil(page).click();
        await customBox(page).fill('0');
        await finish(page);
        expect(await pencil(page).textContent(), 'The custom card displays the zero limit').toContain('$0.00');
        await pencil(page).click();
        expect(await customBox(page).inputValue(), 'Reopening preserves the typed zero').toBe('0');
        if (exit === 'blur') await pictures(page, info, 'custom-limit');
        await finish(page);
        await review(page);
        expect(await nextLimits(data)).toEqual([0]);
    });

    test(`BU-6 clearing Custom via ${exit} selects Keep and saves the original limit`, async ({ page, request }) => {
        const data = await seed(page, request);
        await openHealth(page);
        await openBudgetPrep(page);
        await pencil(page).click();
        await customBox(page).fill('');
        await finish(page);
        expect(await button(page, /check_circle Keep \$500\.00/).isVisible(), 'Keep is selected after clearing').toBe(true);
        await expect(wizard(page)).not.toContainText('$NaN');
        await review(page);
        expect(await nextLimits(data)).toEqual([500]);
    });

    test(`BU-6 invalid Custom via ${exit} shows an error and does not save a negative limit`, async ({ page, request }) => {
        const data = await seed(page, request);
        await openHealth(page);
        await openBudgetPrep(page);
        await pencil(page).click();
        await customBox(page).fill('-5');
        await finish(page);
        expect(await wizard(page).getByText(customProblem, { exact: true }).isVisible(),
            'Invalid Custom shows the inline amount sentence').toBe(true);
        await button(page, /Create & Review/).click();
        expect(await nextLimits(data)).toEqual([]);
        await button(page, /Keep \$500\.00/).click();
        await review(page);
        expect(await nextLimits(data)).toEqual([500]);
    });
}

async function enableGhostMoney(page: Page) {
    await button(page, /Rollover Surplus/).click();
    await openBudgetPrep(page);
    await review(page);
    await button(page, /No, it's missing/).click();
    await expect(wizard(page).getByText(/Zero Carry/)).toBeVisible();
}

test('BU-7 switching from missing money to a goal closes and funds the goal', async ({ page, request }) => {
    const data = await seed(page, request);
    await openHealth(page);
    await enableGhostMoney(page);
    await backToHealth(page);
    await button(page, /Save to Sinking Fund/).click();
    await wizard(page).getByRole('combobox').selectOption('trip');
    await openBudgetPrep(page);
    await review(page);
    await confirm(page).click();
    const refusal = page.getByText('Check the month, amount and selected goal.', { exact: true });
    await expect(refusal.or(page.getByText(`${previousName} closed`, { exact: true }))).toBeVisible();
    expect(await refusal.isVisible(),
        'The close command did not refuse the stale zero carry').toBe(false);
    expect(await finalized(data)).toMatchObject({ selectedAction: 'sinking_fund', targetGoalId: 'trip', surplus: 300, carryAmount: 0 });
    expect(await data.get('goals/trip')).toMatchObject({ savedAmount: 400 });
});

test('BU-7 switching from missing money to debt clears the missing-money choice', async ({ page, request }) => {
    const data = await seed(page, request);
    await openHealth(page);
    await enableGhostMoney(page);
    await backToHealth(page);
    await button(page, /Plan a Debt Payment/).click();
    await openBudgetPrep(page);
    await review(page);
    expect(await wizard(page).getByText(/Zero Carry/).isVisible(), 'Summary no longer has Zero Carry').toBe(false);
    await expect(wizard(page).getByText(/Debt Payment Intention/)).toBeVisible();
    await confirm(page).click();
    expect(await finalized(data)).toMatchObject({ selectedAction: 'debt', surplus: 300 });
});

function draft(value: number) {
    return {
        id: previous, isClosed: false, status: 'draft', dateClosed: new Date().toISOString(),
        totalIncome: 500, totalLimit: 500, totalSpend: 200, surplus: value, surplusBasis: 'cashflow' as const, adjustedSurplus: value,
        selectedAction: value < 0 ? 'deduct' : 'debt',
    };
}

test('BU-7 a changed draft action loaded into the open wizard clears missing money', async ({ page, request }) => {
    const data = await seed(page, request);
    await openHealth(page);
    await enableGhostMoney(page);
    await data.set(closurePath, draft(300));
    await expect(wizard(page).getByRole('heading', { name: `Preparing ${previousName}` })).toBeVisible();
    expect(await wizard(page).getByText(/Zero Carry/).isVisible(), 'Loading the changed draft action clears Zero Carry').toBe(false);
    await expect(wizard(page).getByText(/Debt Payment Intention/)).toBeVisible();
});

for (const value of [0, -25]) {
    test(`BU-6 resumes an old draft whose adjustment was ${value}`, async ({ page, request }) => {
        const data = await seed(page, request);
        await data.set(closurePath, draft(value));
        await openHealth(page);
        await button(page, /Edit Adjustment/).click();
        await expect(amountBox(page)).toHaveValue(String(value));
        await button(page, /^check$/).click();
        await openBudgetPrep(page);
        await review(page);
        await expect(wizard(page).getByText(/Zero Carry/)).toHaveCount(0);
        await confirm(page).click();
        expect(await finalized(data)).toMatchObject({ adjustedSurplus: value, surplus: value });
    });
}

test('MF-1 invalid Adjust Reality blocks a goal close until the adjustment is corrected', async ({ page, request }, info) => {
    const data = await seed(page, request);
    await openHealth(page);
    await button(page, /Adjust Reality/).click();
    await amountBox(page).fill('25x');
    await button(page, /^check$/).click();
    await button(page, /Save to Sinking Fund/).click();
    await wizard(page).getByRole('combobox').selectOption('trip');
    await openBudgetPrep(page);
    await review(page);

    const reason = wizard(page).getByRole('alert').filter({
        hasText: 'Go back to Financial Health and enter a valid amount or clear the adjustment.',
    });
    await confirm(page).click();
    await expect(reason.or(page.getByText(`${previousName} closed`, { exact: true }))).toBeVisible();
    expect({
        reason: await reason.isVisible(),
        closure: (await data.get(closurePath))?.status ?? null,
        goalSavedAmount: (await data.get('goals/trip'))?.savedAmount,
    }, 'Invalid Adjust Reality shows a reason and leaves the closure and goal untouched').toEqual({
        reason: true, closure: null, goalSavedAmount: 100,
    });
    await pictures(page, info, 'invalid-adjustment');

    await backToHealth(page);
    await button(page, /Edit Adjustment/).click();
    await expect(amountBox(page)).toHaveValue('25x');
    await amountBox(page).fill('25');
    await button(page, /^check$/).click();
    await openBudgetPrep(page);
    await review(page);
    await expect(reason).toHaveCount(0);
    await confirm(page).click();
    expect(await finalized(data)).toMatchObject({ status: 'finalized', adjustedSurplus: 25, surplus: 25, selectedAction: 'sinking_fund' });
    expect(await data.get('goals/trip')).toMatchObject({ savedAmount: 125 });
});

test('MF-2 Adjust Reality uses the default keyboard and Custom keeps decimal input', async ({ page, request }) => {
    await seed(page, request);
    await openHealth(page);
    await button(page, /Adjust Reality/).click();
    expect(await amountBox(page).getAttribute('inputmode'), 'Adjust Reality has no inputMode override').toBeNull();
    await amountBox(page).fill('-25');
    await expect(button(page, /Deduct from Next Month/)).toBeVisible();
    await openBudgetPrep(page);
    await pencil(page).click();
    await expect(customBox(page)).toHaveAttribute('inputmode', 'decimal');
});

test('MF-3 loading a legacy draft without an action keeps the current choice and Zero Carry', async ({ page, request }) => {
    const data = await seed(page, request);
    await openHealth(page);
    await enableGhostMoney(page);

    // An old draft has no basis either, so its typed 175 is cleared and the month's own 300 stays.
    const { selectedAction: _omitted, surplusBasis: _none, ...legacyDraft } = draft(175);
    await data.set(closurePath, legacyDraft);
    await expect(wizard(page).getByRole('heading', { name: `Preparing ${previousName}` })).toBeVisible();
    await expect(page.getByText(/^Your saved adjustment was cleared/)).toBeVisible();
    await expect(wizard(page).getByText(/left \(income less spending\)\. Confirm the amount/)).toContainText('$300.00');
    expect(await wizard(page).getByText(/Zero Carry/).isVisible(), 'A legacy draft with no action keeps Zero Carry').toBe(true);
    await confirm(page).click();
    expect(await finalized(data)).toMatchObject({ selectedAction: 'rollover', surplus: 0, carryAmount: 0 });
});

test('MF-4 Save Draft refuses unreadable Adjust Reality and accepts corrected or cleared input', async ({ page, request }, info) => {
    const data = await seed(page, request);
    await openHealth(page);
    await button(page, /Adjust Reality/).click();
    await amountBox(page).fill('$25');
    await button(page, /^check$/).click();
    await button(page, /Save to Sinking Fund/).click();
    await wizard(page).getByRole('combobox').selectOption('trip');

    const saveDraft = button(page, /^Save Draft$/);
    const reason = page.getByText('Go back to Financial Health and enter a valid amount or clear the adjustment.', { exact: true });
    const saved = page.getByText('Draft saved! You can resume this later.', { exact: true });
    await saveDraft.click();
    await expect(reason.or(saved)).toBeVisible();
    expect({
        reason: await reason.isVisible(),
        closure: await data.get(closurePath),
        goalSavedAmount: (await data.get('goals/trip'))?.savedAmount,
    }, 'Unreadable Adjust Reality shows a reason and leaves the draft and goal untouched').toEqual({
        reason: true, closure: null, goalSavedAmount: 100,
    });
    await pictures(page, info, 'invalid-draft');

    await button(page, /Edit Adjustment/).click();
    await expect(amountBox(page)).toHaveValue('$25');
    await amountBox(page).fill('25');
    await button(page, /^check$/).click();
    await saveDraft.click();
    await expect.poll(() => data.get(closurePath)).toMatchObject({
        status: 'draft', adjustedSurplus: 25, surplus: 25, selectedAction: 'sinking_fund', targetGoalId: 'trip',
    });
    await expect(wizard(page).getByRole('heading', { name: `Preparing ${previousName}` })).toBeVisible();

    await button(page, /Edit Adjustment/).click();
    await amountBox(page).fill('');
    await button(page, /^check$/).click();
    await saveDraft.click();
    await expect.poll(() => data.get(closurePath)).toMatchObject({
        status: 'draft', surplus: 300, selectedAction: 'sinking_fund', targetGoalId: 'trip',
    });
    expect(await data.get(closurePath)).not.toHaveProperty('adjustedSurplus');
    expect(await data.get('goals/trip')).toMatchObject({ savedAmount: 100 });
});
