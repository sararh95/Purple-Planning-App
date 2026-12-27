import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const now = new Date();
const monthDate = (offset: number) => new Date(now.getFullYear(), now.getMonth() + offset, 1);
const monthId = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const monthLabel = (date: Date) => date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

const twoMonthsAgoDate = monthDate(-2);
const previousDate = monthDate(-1);
const currentDate = monthDate(0);
const twoMonthsAgo = monthId(twoMonthsAgoDate);
const previous = monthId(previousDate);
const current = monthId(currentDate);
const twoMonthsAgoLabel = monthLabel(twoMonthsAgoDate);
const previousLabel = monthLabel(previousDate);

const amountBox = (page: Page) => page.getByText('AMOUNT TO ALLOCATE', { exact: true }).locator('..').getByRole('textbox');
const wizard = (page: Page) => page.locator('fieldset').filter({
    has: page.getByRole('heading', { name: new RegExp(previousLabel) }),
});

async function openPreviousMonthHealth(page: Page) {
    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: /Close Month$|Prepare Month End|Resume Month End/ }).click();
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
        await page.getByRole('button', { name }).click();
    }
    await expect(wizard(page).getByRole('heading', { name: 'Action Plan' })).toBeVisible();
}

test('3,000 income / 2,500 spending / 500 limits shows +$500 on both Month End and Budget', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-parity');
    const data = await financeEmulator(page, request);

    await data.set('budgets/groceries', { id: 'groceries', month: previous, category: 'Groceries', limit: 500, spent: 0, type: 'need' });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${previous}-05`, amount: 3000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/expenses', { id: 'expenses', date: `${previous}-12`, amount: 2500, type: 'expense', category: 'Groceries', description: 'Monthly bills' });

    await openPreviousMonthHealth(page);

    await expect(wizard(page).getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('+$500.00');
    await expect(wizard(page).getByText('Left to carry', { exact: true })).toBeVisible();
    await expect(wizard(page).getByText(/^Carried in from /)).toHaveCount(0);
    await expect(wizard(page).getByText('Total Income', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('$3,000.00');
    await expect(wizard(page).getByText('Total Spend', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('$2,500.00');
    await expect(wizard(page).getByText('Budget limits $500.00, over by $2,000.00', { exact: true })).toBeVisible();

    await wizard(page).getByRole('button', { name: /Rollover Surplus/ }).click();
    await wizard(page).getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await wizard(page).getByRole('button', { name: 'Create & Review' }).click();

    await expect(wizard(page).getByText(/You have \$500\.00 left \(income less spending\)\./)).toBeVisible();
    await wizard(page).getByRole('button', { name: /Confirm & Close Month/ }).click();

    await expect(page).toHaveURL(new RegExp(`/#/budget\\?month=${current}`));
    const savedClosure = await data.get(`monthlyClosures/${previous}`);
    expect(savedClosure).toMatchObject({
        status: 'finalized',
        surplus: 500,
        carryAmount: 500,
        totalIncome: 3000,
        totalSpend: 2500,
        totalLimit: 500,
        surplusBasis: 'cashflow',
    });

    await expect(page.getByText('Total Income', { exact: true }).locator('..').getByRole('heading')).toHaveText('$500.00');
    await page.getByRole('button', { name: 'Edit Income', exact: true }).click();
    await expect(page.getByText('Money left from last month, added to your allowance', { exact: true })).toBeVisible();
    await expect(page.getByText('+$500.00', { exact: true })).toBeVisible();
});

test('carry-in shows three lines on Month End and carries the combined amount to Budget', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-carry-in');
    const data = await financeEmulator(page, request);

    await data.set(`monthlyClosures/${twoMonthsAgo}`, {
        id: twoMonthsAgo, isClosed: true, status: 'finalized', dateClosed: new Date().toISOString(),
        totalIncome: 3000, totalSpend: 2500, totalLimit: 500, surplus: 500, surplusBasis: 'cashflow',
        selectedAction: 'rollover', carryAmount: 500, effectsVersion: 1,
    });
    await data.set('budgets/living', { id: 'living', month: previous, category: 'Living', limit: 2000, spent: 0, type: 'need' });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${previous}-05`, amount: 3000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/spending', { id: 'spending', date: `${previous}-14`, amount: 3200, type: 'expense', category: 'Living', description: 'Rent and groceries' });

    await openPreviousMonthHealth(page);

    await expect(wizard(page).getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::span[1]')).toHaveText('-$200.00');
    await expect(wizard(page).getByText(`Carried in from ${twoMonthsAgoLabel}`, { exact: true }).locator('xpath=following-sibling::span[1]')).toHaveText('+$500.00');
    await expect(wizard(page).getByText('Left to carry', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('+$300.00');

    await wizard(page).getByRole('button', { name: /Rollover Surplus/ }).click();
    await wizard(page).getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await wizard(page).getByRole('button', { name: 'Create & Review' }).click();
    await wizard(page).getByRole('button', { name: /Confirm & Close Month/ }).click();

    await expect(page).toHaveURL(new RegExp(`/#/budget\\?month=${current}`));
    expect(await data.get(`monthlyClosures/${previous}`)).toMatchObject({ surplus: 300, carryAmount: 300, surplusBasis: 'cashflow' });
    await expect(page.getByText('Total Income', { exact: true }).locator('..').getByRole('heading')).toHaveText('$300.00');
});

test('refund counts once, card interest counts without principal, and Emergency Dip and legacy carry rows are excluded', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-rules');
    const data = await financeEmulator(page, request);

    await data.set('debts/coral-card', { id: 'coral-card', name: 'Coral Card', type: 'credit_card', balance: 0, rate: 18, minPayment: 25 });
    await data.set('budgets/groceries', { id: 'groceries', month: previous, category: 'Groceries', limit: 600, spent: 0, type: 'need' });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${previous}-05`, amount: 2000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/refund', { id: 'refund', date: `${previous}-11`, amount: 100, type: 'income', category: 'Groceries', description: 'Store refund' });
    await data.set('transactions/dip', { id: 'dip', date: `${previous}-01`, amount: 300, type: 'income', category: 'Emergency Dip', description: 'Emergency Dip (Loan from Future)' });
    await data.set('transactions/legacy-in', { id: 'legacy-in', date: `${previous}-01`, amount: 250, type: 'income', category: 'Rollover Surplus', description: 'Surplus from prior month' });
    await data.set('transactions/legacy-out', { id: 'legacy-out', date: `${previous}-01`, amount: 120, type: 'expense', category: 'Debt', description: 'Deficit from prior month' });
    await data.set('transactions/groceries-buy', { id: 'groceries-buy', date: `${previous}-08`, amount: 500, type: 'expense', category: 'Groceries', sourceDebtId: 'coral-card', description: 'Market run' });
    await data.set('transactions/card-pay', { id: 'card-pay', date: `${previous}-19`, amount: 515.25, principalAmount: 500, type: 'expense', category: 'Debt', linkedDebtId: 'coral-card', description: 'Coral Card payment' });

    await openPreviousMonthHealth(page);

    // Income: 2000 + 100 refund = 2100. Spending: 500 + 15.25 interest = 515.25. Result: +1584.75.
    await expect(wizard(page).getByText('Total Income', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('$2,100.00');
    await expect(wizard(page).getByText('Total Spend', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('$515.25');
    await expect(wizard(page).getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('+$1,584.75');
});

test('no income with spending shows missing-income notice and negative Budget label', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-no-income');
    const data = await financeEmulator(page, request);

    await data.set('budgets/utilities', { id: 'utilities', month: previous, category: 'Utilities', limit: 800, spent: 0, type: 'need' });
    await data.set('budgets/utilities-now', { id: 'utilities-now', month: current, category: 'Utilities', limit: 200, spent: 0, type: 'need' });
    await data.set('transactions/power', { id: 'power', date: `${previous}-10`, amount: 400, type: 'expense', category: 'Utilities', description: 'Power bill' });

    await openPreviousMonthHealth(page);

    await expect(wizard(page).getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('-$400.00');
    await expect(wizard(page).getByText('No income was recorded this month. Is any income missing?', { exact: true })).toBeVisible();
    await expect(wizard(page).getByRole('button', { name: /Deduct from Next Month/ })).toBeVisible();

    await page.goto(`/#/budget?month=${current}`);
    await page.getByRole('button', { name: 'Edit Income', exact: true }).click();
    await expect(page.getByText("Last month's minus, taken off your allowance", { exact: true })).toBeVisible();
    await expect(page.getByText('-$400.00', { exact: true })).toBeVisible();
});

test('closed month keeps its saved result and reopened month uses the new cashflow result', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-closed-reopen');
    const data = await financeEmulator(page, request);

    await data.set('budgets/food', { id: 'food', month: previous, category: 'Food', limit: 500, spent: 0, type: 'need' });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${previous}-05`, amount: 3000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/groceries', { id: 'groceries', date: `${previous}-12`, amount: 2500, type: 'expense', category: 'Food', description: 'Groceries' });
    await data.set(`monthlyClosures/${previous}`, {
        id: previous, isClosed: true, status: 'finalized', dateClosed: new Date().toISOString(),
        totalSpend: 100, totalLimit: 850, surplus: 750, selectedAction: 'rollover', carryAmount: 750, effectsVersion: 1,
    });

    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: /Review Closed Month/ }).click();

    await expect(wizard(page).getByRole('heading', { name: 'Closed Month Summary' })).toBeVisible();
    await expect(wizard(page).getByText('Saved Result', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('+$750.00');
    await expect(wizard(page).getByText('Carried to next month: $750.00', { exact: true })).toBeVisible();

    // A changed amount on a closed month is refused with a reason, not accepted and forgotten.
    const back = wizard(page).getByRole('button', { name: /Back$/ });
    await back.click();
    await expect(wizard(page).getByText('AI Budget Prep')).toBeVisible();
    await back.click();
    await wizard(page).getByRole('button', { name: /Adjust Reality/ }).click();
    await amountBox(page).fill('100');
    await wizard(page).getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await wizard(page).getByRole('button', { name: 'Create & Review' }).click();
    await wizard(page).getByRole('button', { name: 'Update Closure' }).click();
    await expect(wizard(page).getByRole('alert').filter({ hasText: 'This month is closed. Reopen it before you change the amount.' })).toBeVisible();
    expect(await data.get(`monthlyClosures/${previous}`)).toMatchObject({ status: 'finalized', surplus: 750, carryAmount: 750 });

    await wizard(page).getByRole('button', { name: /Reopen Month/ }).click();
    await expect(page.getByRole('button', { name: /Resume Month End/ })).toBeVisible();

    await page.getByRole('button', { name: /Resume Month End/ }).click();
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
        await page.getByRole('button', { name }).click();
    }
    await expect(wizard(page).getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('+$500.00');
    await wizard(page).getByRole('button', { name: /Rollover Surplus/ }).click();
    await wizard(page).getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await wizard(page).getByRole('button', { name: 'Create & Review' }).click();
    await wizard(page).getByRole('button', { name: /Confirm & Close Month/ }).click();

    await expect.poll(async () => (await data.get(`monthlyClosures/${previous}`))?.status).toBe('finalized');
    expect(await data.get(`monthlyClosures/${previous}`)).toMatchObject({
        surplus: 500,
        carryAmount: 500,
        totalIncome: 3000,
        surplusBasis: 'cashflow',
    });
});

test('draft clears a wrong-sign action and an old-basis manual adjustment with notice', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-draft-reconcile');
    const data = await financeEmulator(page, request);

    await data.set('budgets/food', { id: 'food', month: previous, category: 'Food', limit: 800, spent: 0, type: 'need' });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${previous}-05`, amount: 1000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/bills', { id: 'bills', date: `${previous}-15`, amount: 1300, type: 'expense', category: 'Food', description: 'Bills' });
    await data.set(`monthlyClosures/${previous}`, {
        id: previous, isClosed: false, status: 'draft', dateClosed: new Date().toISOString(),
        totalLimit: 800, totalSpend: 500, surplus: 250, adjustedSurplus: 250, selectedAction: 'rollover',
    });

    await openPreviousMonthHealth(page);

    await expect(wizard(page).getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]')).toHaveText('-$300.00');
    await expect(page.getByText("Your saved adjustment was cleared because this month's result now uses income less spending.", { exact: true })).toBeVisible();
    await expect(wizard(page).getByRole('button', { name: /Adjust Reality/ })).toBeVisible();

    await wizard(page).getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await wizard(page).getByRole('button', { name: 'Create & Review' }).click();
    await wizard(page).getByRole('button', { name: /Confirm & Close Month/ }).click();
    await expect(wizard(page).getByRole('alert').filter({ hasText: 'Choose what to do with the leftover money first.' })).toBeVisible();
    await expect(wizard(page).getByText('You have not chosen what to do with this amount.')).toBeVisible();

    // The draft does not choose for her either.
    await wizard(page).getByRole('button', { name: 'Save Draft' }).click();
    await expect.poll(async () => (await data.get(`monthlyClosures/${previous}`)).surplus).toBe(-300);
    expect(await data.get(`monthlyClosures/${previous}`)).not.toHaveProperty('selectedAction');
});

test('a typed amount is what is left, and a save of another month does not wipe it', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-typed-amount');
    const data = await financeEmulator(page, request);
    const closure = (id: string, more: object) => ({ id, dateClosed: new Date().toISOString(), totalSpend: 0, totalLimit: 0, surplus: 500, selectedAction: 'rollover', ...more });
    const closed = { isClosed: true, status: 'finalized', carryAmount: 500, effectsVersion: 1 };

    await data.set('budgets/food', { id: 'food', month: previous, category: 'Food', limit: 800, spent: 0, type: 'need' });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${previous}-05`, amount: 3000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/bills', { id: 'bills', date: `${previous}-15`, amount: 3200, type: 'expense', category: 'Food', description: 'Bills' });
    await data.set(`monthlyClosures/${twoMonthsAgo}`, closure(twoMonthsAgo, closed));
    await data.set(`monthlyClosures/${previous}`, closure(previous, { isClosed: false, status: 'draft', surplus: 300, surplusBasis: 'cashflow' }));

    await openPreviousMonthHealth(page);
    const left = wizard(page).getByText('Left to carry', { exact: true }).locator('xpath=following-sibling::div[1]');
    await expect(left).toHaveText('+$300.00');
    await wizard(page).getByRole('button', { name: /Adjust Reality/ }).click();
    await amountBox(page).fill('80');
    await expect(left).toHaveText('+$80.00');
    await expect(wizard(page).getByText('Your adjustment', { exact: true }).locator('xpath=following-sibling::span[1]')).toHaveText('-$220.00');

    // Another window changes the month before. The new carry on this screen shows that the save arrived.
    await data.set(`monthlyClosures/${twoMonthsAgo}`, closure(twoMonthsAgo, { ...closed, surplus: 400, carryAmount: 400 }));
    await expect(wizard(page).getByText(/^Carried in from /).locator('xpath=following-sibling::span[1]')).toHaveText('+$400.00');
    await expect(amountBox(page)).toHaveValue('80');
    await expect(left).toHaveText('+$80.00');

    await wizard(page).getByRole('button', { name: /Rollover Surplus/ }).click();
    await wizard(page).getByRole('button', { name: 'Next: Prepare Budgets' }).click();
    await wizard(page).getByRole('button', { name: 'Create & Review' }).click();
    await expect(wizard(page).getByText('You have $80.00 left (the amount you typed).')).toBeVisible();
    await wizard(page).getByRole('button', { name: /Confirm & Close Month/ }).click();
    await expect.poll(async () => (await data.get(`monthlyClosures/${previous}`)).status).toBe('finalized');
    expect(await data.get(`monthlyClosures/${previous}`)).toMatchObject({ surplus: 80, carryAmount: 80, carryIn: 400 });
});

test('an Emergency Dip takes money from the next month only when it is spent', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'surplus-dip-preview');
    const data = await financeEmulator(page, request);

    const next = monthId(monthDate(1));
    await data.set('debts/coral-card', { id: 'coral-card', name: 'Coral Card', type: 'credit_card', balance: 200, rate: 18, minPayment: 25 });
    await data.set('budgets/food-cur', { id: 'food-cur', month: current, category: 'Groceries', limit: 500, spent: 0, type: 'need' });
    await data.set('budgets/food-next', { id: 'food-next', month: next, category: 'Groceries', limit: 500, spent: 0, type: 'need' });
    await data.set('transactions/cur-in', { id: 'cur-in', date: `${current}-05`, amount: 3000, type: 'income', category: 'Salary', description: 'Paycheck' });
    await data.set('transactions/cur-out', { id: 'cur-out', date: `${current}-10`, amount: 2500, type: 'expense', category: 'Groceries', description: 'Monthly bills' });
    await data.set('transactions/next-in', { id: 'next-in', date: `${next}-05`, amount: 3000, type: 'income', category: 'Salary', description: 'Next paycheck' });

    await page.goto(`/#/budget?month=${current}`);
    await page.getByRole('button', { name: /Get Emergency Funds/ }).click();
    await page.getByPlaceholder('0.00').fill('200');

    await expect(page.getByText("Next Month's Starting Balance", { exact: true })).toHaveCount(0);
    await expect(page.getByText('if you spend it all', { exact: true }).locator('..')).toContainText('-$200.00');
    await page.getByRole('button', { name: 'Confirm Dip', exact: true }).click();
    await expect.poll(async () => (await data.list('transactions')).filter(row => row.category === 'Emergency Dip').length).toBe(1);

    await page.getByRole('button', { name: 'chevron_right' }).click();
    const nextIncome = page.getByText('Total Income', { exact: true }).locator('..').getByRole('heading');
    await expect(nextIncome).toHaveText('$3,500.00');
    await data.set('transactions/dip-spent', { id: 'dip-spent', date: `${current}-11`, amount: 200, type: 'expense', category: 'Groceries', description: 'Spent the dip' });
    await expect(nextIncome).toHaveText('$3,300.00');
});
