import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const preferencesPath = 'settings/preferences';
const firstGoal = 'travel';
const secondGoal = 'reserve';
const defaultDraft = { isActive: false, maxDaily: 5, buffer: 100, targetGoalId: '' };
const successText = 'Micro-savings settings updated!';
const invalidBufferText = 'Enter a valid minimum checking balance buffer.';
const unrelatedPreferences = { theme: 'light', currency: 'USD', emailNotifications: true, budgetStrategy: 'envelope' };
const widths = [390, 1280];

type FinanceData = Awaited<ReturnType<typeof financeEmulator>>;

async function account(page: Page, request: APIRequestContext) {
    await signUp(page, 'honest-controls');
    const data = await financeEmulator(page, request);
    await data.set(preferencesPath, {
        theme: 'dark',
        currency: 'USD',
        emailNotifications: false,
        microSavings: { isActive: false, maxDaily: 5, buffer: 100 },
    });
    await settleWrites(page);
    return data;
}

async function seedGoals(data: FinanceData) {
    for (const [id, name] of [[firstGoal, 'Travel savings'], [secondGoal, 'Repair reserve']]) {
        await data.set(`goals/${id}`, { id, name, targetAmount: 500, savedAmount: 50, type: 'short-term' });
    }
}

async function seedPreferences(data: FinanceData, draft = defaultDraft, theme = unrelatedPreferences.theme) {
    await data.set(preferencesPath, { ...unrelatedPreferences, theme, microSavings: draft });
    return data.get(preferencesPath);
}

function microControls(page: Page) {
    const configuration = page.getByRole('heading', { name: 'Configuration', exact: true }).locator('../..');
    const status = page.getByRole('heading', { name: /^(Feature Status|Micro-savings preference)$/ }).locator('../../..');
    return {
        configuration,
        status,
        toggle: status.locator('button'),
        limit: configuration.getByRole('slider'),
        buffer: configuration.getByRole('spinbutton'),
        goal: configuration.getByRole('combobox'),
        save: configuration.getByRole('button', { name: 'Save Settings', exact: true }),
        success: page.getByText(successText, { exact: true }),
    };
}

async function openMicro(page: Page, withGoals: boolean) {
    await page.goto('/#/micro-savings');
    const controls = microControls(page);
    await expect(controls.save).toBeVisible();
    if (withGoals) {
        await expect(controls.goal.locator(`option[value="${firstGoal}"]`)).toHaveText('Travel savings');
        await expect(controls.goal.locator(`option[value="${secondGoal}"]`)).toHaveText('Repair reserve');
    }
    return controls;
}

async function readBrowserPreferences(page: Page, uid: string) {
    return page.evaluate(async (userId) => {
        const appModule = '/src/config/firebase.ts';
        const firestoreModule = performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/firebase_firestore.js'))?.name;
        if (!firestoreModule) throw new Error('The browser has not loaded the app Firestore module');
        const { db } = await import(/* @vite-ignore */ appModule);
        const { doc, getDocFromServer }: typeof import('firebase/firestore') =
            await import(/* @vite-ignore */ firestoreModule);
        return (await getDocFromServer(doc(db, 'users', userId, 'settings', 'preferences'))).data();
    }, uid);
}

async function settleWrites(page: Page) {
    await page.evaluate(async () => {
        const appModule = '/src/config/firebase.ts';
        const firestoreModule = performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/firebase_firestore.js'))?.name;
        if (!firestoreModule) throw new Error('The browser has not loaded the app Firestore module');
        const { db } = await import(/* @vite-ignore */ appModule);
        const { waitForPendingWrites }: typeof import('firebase/firestore') =
            await import(/* @vite-ignore */ firestoreModule);
        await waitForPendingWrites(db);
    });
}

async function absent(locator: Locator, label: string) {
    expect.soft(await locator.count(), label).toBe(0);
}

function localDate(monthOffset = 0) {
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-01`;
}

async function expense(data: FinanceData, id: string, description: string, amount: number, category: string, monthOffset = 0) {
    await data.set(`transactions/${id}`, { id, description, amount, category, date: localDate(monthOffset), type: 'expense' });
}

function headingCard(page: Page, name: string, ancestor: string) {
    return page.getByRole('heading', { name, exact: true }).locator(ancestor);
}

async function openBudget(page: Page) {
    await page.goto('/#/budget?setup=true');
    const heading = page.getByRole('heading', { name: /Choose Your Budgeting Strategy/ });
    await expect(heading).toBeVisible();
    return heading.locator('../..');
}

async function useEnvelope(page: Page) {
    await page.getByRole('heading', { name: 'The Envelope System' }).click();
    const heading = page.getByRole('heading', { name: "Let's lock in your income" });
    await expect(heading).toBeVisible();
    return heading.locator('../..');
}

async function continueToEnvelopes(page: Page) {
    await page.getByRole('button', { name: 'Continue to Expenses' }).click();
    const heading = page.getByRole('heading', { name: 'Fill Your Envelopes', exact: true });
    await expect(heading).toBeVisible();
    return heading.locator('../..');
}

test('R1 Budget strategy gives an honest availability message', async ({ page, request }, info) => {
    await account(page, request);
    const step = await openBudget(page);
    const oldButton = step.getByRole('button', { name: /Analyze My Spending/ });
    if (await oldButton.count()) {
        await oldButton.click();
        await expect(page.getByText('Analyzing spending patterns...', { exact: true })).toBeVisible();
        await expect(page.getByText('Analysis complete! Recommendations updated.', { exact: true })).toBeVisible();
        console.log('R1 observed both legacy timer messages');
    }
    expect.soft(await step.getByText('Spending analysis is not available yet.', { exact: true }).isVisible(),
        'R1 unavailable sentence').toBe(true);
    await absent(step.getByText('AI Assistant', { exact: true }), 'R1 AI Assistant');
    await absent(step.getByText(/analyze your past spending patterns/), 'R1 past spending claim');
    await absent(oldButton, 'R1 Analyze My Spending button');
    await page.screenshot({ path: info.outputPath('budget-strategy.png') });
});

for (const width of widths) {
    test(`R1a Budget header exposes working month navigation at ${width}px`, async ({ page, request }) => {
        await page.setViewportSize({ width, height: 844 });
        await account(page, request);
        await openBudget(page);
        const header = page.locator('header').filter({ has: page.getByText('chevron_right', { exact: true }) });
        const importSubscriptions = header.getByTitle("Import Active Subscriptions as 'Wants'");
        const actions = importSubscriptions.locator('..');
        await expect(header.getByRole('button', { name: 'chevron_right', exact: true })).toBeVisible();
        await expect(importSubscriptions).toBeVisible();
        await absent(actions.getByRole('button', { name: 'notifications', exact: true }), 'R1a notification button');
        await absent(actions.locator('span.absolute.top-2.right-2.size-2.bg-red-500.rounded-full'), 'R1a notification red dot');
    });
}

test('R1b Budget income explains the manual monthly amount', async ({ page, request }) => {
    await account(page, request);
    await openBudget(page);
    const income = await useEnvelope(page);
    await income.getByPlaceholder('Enter amount').fill('1250');
    expect.soft(await income.getByRole('heading', { name: 'Monthly Budget Estimate', exact: true }).isVisible(), 'R1b estimate heading').toBe(true);
    expect.soft(await income.getByText('The estimated amount available to budget this month is $1,250.00.', { exact: true }).isVisible(),
        'R1b estimate sentence').toBe(true);
    await absent(income.getByText('AI Insight', { exact: true }), 'R1b AI Insight');
    await absent(income.getByText(/Based on your history/), 'R1b history recommendation');
    await absent(income.getByText('auto_awesome', { exact: true }), 'R1b sparkle icon');
    await continueToEnvelopes(page);
});

test('R1c Budget scans transaction categories without importing them', async ({ page, request }) => {
    const data = await account(page, request);
    const category = 'Community gardening';
    await expense(data, 'garden', 'Garden supplies fixture', 24, category);
    const budgetsBefore = await data.list('budgets');
    await openBudget(page);
    const income = await useEnvelope(page);
    await income.getByPlaceholder('Enter amount').fill('1250');
    const envelopes = await continueToEnvelopes(page);
    const scan = envelopes.getByRole('button', { name: /Scan for Missing Categories/ });
    const oldScan = envelopes.getByRole('button', { name: /AI Auto-Generate/ });
    await scan.or(oldScan).click();
    const dialog = page.getByRole('dialog', { name: 'Import Categories' });
    await expect(dialog.getByText(category, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await settleWrites(page);
    expect(await data.list('budgets')).toEqual(budgetsBefore);
    expect.soft(await scan.count(), 'R1c category scan label').toBe(1);
    await absent(oldScan, 'R1c AI Auto-Generate');
    expect.soft(await scan.getByText('manage_search', { exact: true }).count(), 'R1c category scan search icon').toBe(1);
});

test('G1 Envelope strategy saves and opens the income step', async ({ page, request }) => {
    const data = await account(page, request);
    await openBudget(page);
    await useEnvelope(page);
    expect(await data.get(preferencesPath)).toMatchObject({ budgetStrategy: 'envelope' });
});

async function seedLoan(data: FinanceData) {
    await data.set('debts/loan', { id: 'loan', name: 'Synthetic loan', type: 'student_loan', balance: 500, rate: 5, minPayment: 25, dueDate: 15 });
    await data.set(preferencesPath, { ...await data.get(preferencesPath), debtStrategy: 'avalanche' });
}

async function openPlanning(page: Page) {
    await page.goto('/#/planning');
    const heading = page.getByRole('heading', { name: 'Financial Planning Hub' });
    await expect(heading).toBeVisible();
    return page.locator('header').filter({ has: heading });
}

async function debtCard(page: Page) {
    const card = headingCard(page, 'Debt Management', '../../..');
    const balance = card.getByText('Total Debt Balance', { exact: true }).locator('..');
    await expect(balance.getByRole('heading', { name: '$500', exact: true })).toBeVisible();
    await expect(balance.getByText(/^avalanche Method$/i)).toHaveText('Avalanche Method', { useInnerText: true });
    await expect(card.getByRole('link', { name: 'Payoff Calc', exact: true })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Strategy', exact: true })).toBeVisible();
    return card;
}

test('R2 Planning debt card shows the real balance without fixed bars or Focus', async ({ page, request }, info) => {
    const data = await account(page, request);
    await seedLoan(data);
    await openPlanning(page);
    const card = await debtCard(page);
    for (const height of [60, 40, 30, 20]) {
        await absent(card.locator(`[class~="h-[${height}%]"]`), `R2 fixed ${height}% bar`);
    }
    await absent(card.getByText('Focus', { exact: true }), 'R2 Focus markup');
    await card.screenshot({ path: info.outputPath('planning-debt.png') });
});

for (const width of widths) {
    test(`R2a Planning shows the seeded goal without Add at ${width}px`, async ({ page, request }) => {
        await page.setViewportSize({ width, height: 844 });
        const data = await account(page, request);
        await seedGoals(data);
        await openPlanning(page);
        const card = headingCard(page, 'Financial Goals', '../../..');
        await expect(card.getByText('Travel savings', { exact: true })).toBeVisible();
        await absent(card.getByRole('button').filter({ has: page.getByText('add', { exact: true }) }), 'R2a Financial Goals Add');
    });

    test(`R2b Planning shows its working controls at ${width}px`, async ({ page, request }) => {
        await page.setViewportSize({ width, height: 844 });
        await account(page, request);
        const header = await openPlanning(page);
        if (width === 390) {
            await absent(header.getByText('menu', { exact: true }), 'R2b mobile menu icon');
        } else {
            await expect(header.getByRole('link', { name: 'Dashboard', exact: true })).toBeVisible();
            await expect(header.getByRole('link', { name: 'Transactions', exact: true })).toBeVisible();
            await absent(header.getByRole('button', { name: /Add New Plan/ }), 'R2b Add New Plan');
            await absent(header.getByRole('button', { name: 'Planning', exact: true }), 'R2b inert Planning button');
            expect.soft(await header.locator('[aria-current="page"]').filter({ hasText: /^Planning$/ }).count(),
                'R2b current-page Planning label').toBe(1);
        }
        await absent(header.getByPlaceholder('Search functionality...'), 'R2b search input');
        await absent(header.getByText('search', { exact: true }), 'R2b search icon');
        const month = page.getByRole('button', { name: 'Next Month', exact: true });
        await expect(month).toBeVisible();
        await absent(month.locator('../..').getByRole('button', { name: 'tune', exact: true }), 'R2b date tune button');
        const insight = headingCard(page, 'Behavioral Insight', '../..');
        await expect(insight.getByRole('heading', { name: 'Behavioral Insight' })).toBeVisible();
        await expect(insight.locator('p')).not.toBeEmpty();
        await absent(insight.getByRole('button').filter({ has: page.getByText('close', { exact: true }) }), 'R2b Behavioral Insight close');
        const budgeting = headingCard(page, 'Budgeting', '../../../..');
        await expect(budgeting.getByRole('link', { name: 'Manage Budgets' })).toBeVisible();
        await absent(budgeting.getByRole('button', { name: /Transaction Impact/ }), 'R2b Transaction Impact');
    });
}

test('G2 Planning shows the saved debt method and both links open Debt', async ({ page, request }) => {
    const data = await account(page, request);
    await seedLoan(data);
    for (const name of ['Payoff Calc', 'Strategy']) {
        await openPlanning(page);
        await (await debtCard(page)).getByRole('link', { name, exact: true }).click();
        await expect(page).toHaveURL(/#\/debt$/);
        await expect(page.getByText('Synthetic loan', { exact: true }).first()).toBeVisible();
    }
});

const microHeader = (page: Page) => page.locator('header').filter({
    has: page.getByRole('heading', { name: /^(Micro Savings|Automated Micro-Savings)$/ }),
});
const transferCard = (page: Page) => headingCard(page, 'Recent Micro-Transfers', '../..');

async function savingsStats(page: Page, monthly: string, yearly: string) {
    const month = page.getByText('Saved This Month', { exact: true }).locator('..');
    const year = page.getByText('Yearly Projection', { exact: true }).locator('..');
    await expect(month.getByText(monthly, { exact: true })).toBeVisible();
    await expect(year.getByText(yearly, { exact: true })).toBeVisible();
    return month;
}

test('R3a Micro Savings omits the security and comparison claims', async ({ page, request }) => {
    await account(page, request);
    await openMicro(page, false);
    const month = await savingsStats(page, '$0.00', '$0');
    await expect(microHeader(page).getByRole('heading')).toBeVisible();
    await absent(microHeader(page).getByText('Bank-level 256-bit encryption', { exact: true }), 'R3a security badge');
    await absent(month.getByText('+12% vs last mo', { exact: true }), 'R3a fixed comparison');
});

for (const hasHistory of [false, true]) {
    test(`R3b Micro Savings has no zero-month projection ${hasHistory ? 'with transfer history' : 'without transfers'}`, async ({ page, request }) => {
        const data = await account(page, request);
        if (hasHistory) await expense(data, 'old', 'Historical micro transfer', 20, 'Micro-Savings', -1);
        await openMicro(page, false);
        await savingsStats(page, '$0.00', '$0');
        if (hasHistory) await expect(transferCard(page).getByText('Historical micro transfer', { exact: true })).toBeVisible();
        await absent(page.getByRole('heading', { name: 'Savings Growth Projection', exact: true }), 'R3b zero-month projection card');
    });
}

type MicroControls = ReturnType<typeof microControls>;

async function expectToggle(controls: MicroControls, enabled: boolean) {
    if (await controls.toggle.getAttribute('role') === 'switch') {
        await expect(controls.toggle).toHaveAttribute('aria-checked', String(enabled));
    } else {
        const text = enabled ? 'AI is analyzing your spending patterns' : 'Micro-savings are currently paused';
        await expect(controls.status.getByText(text, { exact: true })).toBeVisible();
    }
}

async function watchSuccess(page: Page) {
    await page.evaluate((message) => {
        const body = document.body;
        body.dataset.honestControlsSuccess = 'false';
        const observer = new MutationObserver(records => {
            if (body.textContent?.includes(message) || records.some(record =>
                Array.from(record.addedNodes).some(node => node.textContent?.includes(message)))) {
                body.dataset.honestControlsSuccess = 'true';
                observer.disconnect();
            }
        });
        observer.observe(body, { subtree: true, childList: true, characterData: true });
    }, successText);
}

async function sawSuccess(page: Page) {
    return (await page.locator('body').getAttribute('data-honest-controls-success')) === 'true';
}

async function confirmSave(page: Page, controls: MicroControls) {
    await controls.success.evaluateAll(toasts => {
        for (const toast of toasts) toast.setAttribute('data-previous-save', '');
    });
    await controls.save.click();
    await expect(controls.success.and(page.locator(':not([data-previous-save])'))).toBeVisible();
    await settleWrites(page);
}

async function editDraft(controls: MicroControls) {
    await controls.toggle.click();
    await controls.goal.selectOption(secondGoal);
    await controls.limit.press('End');
}

async function expectSavedDraft(data: FinanceData, before: Record<string, unknown>, draft: typeof defaultDraft) {
    expect(await data.get(preferencesPath)).toEqual({ ...before, microSavings: draft });
}

test('R3c Micro Savings identifies a draft-only preference without transfer promises', async ({ page, request }, info) => {
    const data = await account(page, request);
    const before = await seedPreferences(data);
    const controls = await openMicro(page, false);
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);
    const header = microHeader(page);
    const unavailable = header.getByText('Automatic micro-savings transfers are unavailable.', { exact: true });
    const toggle = controls.status.getByRole('switch', { name: 'Micro-savings preference', exact: true });
    expect.soft(await header.getByRole('heading', { name: 'Micro Savings', exact: true }).count(), 'R3c Micro Savings title').toBe(1);
    await absent(header.getByRole('heading', { name: 'Automated Micro-Savings', exact: true }), 'R3c automated title');
    await absent(header.getByText("Let our AI save the spare change you won't miss.", { exact: true }), 'R3c AI header promise');
    expect.soft(await unavailable.isVisible(), 'R3c unavailable with preference off').toBe(true);
    expect.soft(await controls.status.getByRole('heading', { name: 'Micro-savings preference', exact: true }).count(),
        'R3c preference heading').toBe(1);
    expect.soft(await toggle.count(), 'R3c named toggle').toBe(1);
    expect.soft(await controls.toggle.getAttribute('aria-checked'), 'R3c accessible off state').toBe('false');
    expect.soft(await controls.status.getByText('Preference off.', { exact: true }).count(), 'R3c displayed off state').toBe(1);
    await absent(controls.status.getByText('Micro-savings are currently paused', { exact: true }), 'R3c paused claim');
    await controls.toggle.click();
    expect.soft(await controls.toggle.getAttribute('aria-checked'), 'R3c accessible on state').toBe('true');
    expect.soft(await controls.status.getByText('Preference on.', { exact: true }).count(), 'R3c displayed on state').toBe(1);
    await absent(controls.status.getByText('AI is analyzing your spending patterns', { exact: true }), 'R3c active AI claim');
    expect.soft(await unavailable.isVisible(), 'R3c unavailable with preference on').toBe(true);
    const main = controls.configuration.locator('xpath=ancestor::main');
    await absent(main.getByText('Next Transfer Est.', { exact: true }), 'R3c guessed next transfer');
    await absent(main.getByText('Scheduled for tomorrow', { exact: true }), 'R3c tomorrow schedule');
    await absent(main.getByRole('heading', { name: 'How it works', exact: true }), 'R3c How it works');
    await absent(main.getByText(/We scan your checking account/), 'R3c checking account scan claim');
    await absent(main.getByText(/AI determines an amount/), 'R3c transfer amount claim');
    await absent(main.getByText(/Small amounts move automatically/), 'R3c automatic transfer claim');
    await absent(controls.configuration.getByText('Transfers pause if checking account drops below this amount.', { exact: true }),
        'R3c buffer pause claim');
    await expect(transferCard(page).getByRole('heading', { name: 'Recent Micro-Transfers' })).toBeVisible();
    await absent(transferCard(page).getByRole('button', { name: 'View All', exact: true }), 'R3c View All');
    await settleWrites(page);
    expect(await data.get(preferencesPath), 'R3c toggle left the full saved document alone').toEqual(before);
    await page.screenshot({ path: info.outputPath('micro-savings-preference.png') });
});

test('R4 refuses an empty buffer and keeps the draft and complete saved document', async ({ page, request }) => {
    const data = await account(page, request);
    await seedGoals(data);
    const before = await seedPreferences(data);
    const controls = await openMicro(page, true);
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);
    await editDraft(controls);
    await controls.buffer.fill('');
    await watchSuccess(page);
    await controls.save.click();
    await settleWrites(page);
    const refusal = page.getByText(invalidBufferText, { exact: true });
    const refused = await refusal.isVisible();
    const stored = await data.get(preferencesPath);
    console.log('R4 settled invalid save', JSON.stringify({ refused, success: await sawSuccess(page), before, stored },
        (_key, value) => typeof value === 'number' && !Number.isFinite(value) ? String(value) : value));
    expect.soft(refused, 'R4 exact invalid-buffer refusal').toBe(true);
    await expect.soft(controls.buffer).toHaveValue('');
    expect.soft(await controls.toggle.getAttribute('aria-checked'), 'R4 retains the enabled draft').toBe('true');
    await expect.soft(controls.limit).toHaveValue('50');
    await expect.soft(controls.goal).toHaveValue(secondGoal);
    expect.soft(await sawSuccess(page), 'R4 no success during the invalid attempt').toBe(false);
    await absent(controls.success, 'R4 no success following settlement');
    expect.soft(stored, 'R4 settled refusal preserves every field').toEqual(before);

    if (!refused) return;
    await controls.buffer.fill('125');
    await confirmSave(page, controls);
    await expectSavedDraft(data, before, { isActive: true, maxDaily: 50, buffer: 125, targetGoalId: secondGoal });
});

test('R4a refuses an independently reachable invalid numeric edit', async ({ page, request }) => {
    const data = await account(page, request);
    const before = await seedPreferences(data);
    const controls = await openMicro(page, false);
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);
    const state = () => controls.buffer.evaluate((element: HTMLInputElement) => ({
        value: element.value, badInput: element.validity.badInput,
    }));
    await controls.buffer.fill('9'.repeat(310));
    const overflow = await state();
    let invalidCase = overflow.value && !Number.isFinite(parseInt(overflow.value)) ? 'overflow' : '';
    if (!invalidCase) {
        await controls.buffer.fill('');
        await controls.buffer.press('-');
        if ((await state()).badInput) invalidCase = 'native badInput';
    }
    console.log('R4a numeric input probe', JSON.stringify({ overflow, invalidCase, finalInput: await state() }));
    if (!invalidCase) return;

    await watchSuccess(page);
    await controls.save.click();
    await settleWrites(page);
    const stored = await data.get(preferencesPath);
    expect.soft(await page.getByText(invalidBufferText, { exact: true }).isVisible(), 'R4a exact invalid-buffer refusal').toBe(true);
    expect.soft(await sawSuccess(page), 'R4a no success during the invalid attempt').toBe(false);
    await absent(controls.success, 'R4a no success following settlement');
    expect.soft(stored, 'R4a settled refusal preserves every field').toEqual(before);
});

test('G3 valid buffer saves retain integer conversion and numeric zero', async ({ page, request }) => {
    const data = await account(page, request);
    await seedGoals(data);
    // Older preference documents omit targetGoalId until a goal is chosen.
    await data.set(preferencesPath, { ...unrelatedPreferences, microSavings: { isActive: false, maxDaily: 5, buffer: 100 } });
    const before = await data.get(preferencesPath);
    const controls = await openMicro(page, true);
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);
    await controls.limit.press('End');
    await controls.goal.selectOption(secondGoal);
    for (const [typed, buffer] of [['125', 125], ['126.75', 126], ['0', 0]] as const) {
        await controls.buffer.fill(typed);
        await confirmSave(page, controls);
        await expectSavedDraft(data, before, { isActive: false, maxDaily: 50, buffer, targetGoalId: secondGoal });
        console.log(`G3 typed ${typed}, verified stored buffer ${buffer}`);
    }
});

test('G4 Micro Savings projects twelve monthly contributions from matching transactions', async ({ page, request }, info) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    const data = await account(page, request);
    await expense(data, 'current', 'Current transfer fixture', 12, 'Micro-Savings');
    await expense(data, 'historical', 'Smart Transfer historical fixture', 20, 'Savings', -1);
    await expense(data, 'unrelated', 'Unrelated expense fixture', 90, 'Food');
    await openMicro(page, false);
    await savingsStats(page, '$12.00', '$144');
    const transfers = transferCard(page);
    await expect(transfers.getByText('Current transfer fixture', { exact: true })).toBeVisible();
    await expect(transfers.getByText('Smart Transfer historical fixture', { exact: true })).toBeVisible();
    await absent(transfers.getByText('Unrelated expense fixture', { exact: true }), 'G4 only matching transfers');

    const card = headingCard(page, 'Savings Growth Projection', '../../..');
    const bars = card.locator('.recharts-bar-rectangle path');
    await expect(bars).toHaveCount(12);
    const months = await page.evaluate(() => {
        const today = new Date();
        return Array.from({ length: 12 }, (_, offset) => new Date(today.getFullYear(), today.getMonth() + offset, 1)
            .toLocaleDateString('en-US', { month: 'short' }));
    });
    const tooltip = card.locator('.recharts-default-tooltip');
    for (const [index, month] of months.entries()) {
        await bars.nth(index).hover();
        await expect(tooltip.locator('.recharts-tooltip-label')).toHaveText(month);
        await expect(tooltip.locator('.recharts-tooltip-item-value')).toHaveText(String(12 * (index + 1)));
    }
    expect.soft(await card.getByText("This month's savings divided by 30 is $0.40 per day.", { exact: true }).count(),
        'G4 daily calculation sentence').toBe(1);
    expect.soft(await card.getByText('Projected savings contributions over 12 months', { exact: true }).count(),
        'G4 contributions label').toBe(1);
    await expect(card.getByText('~$144', { exact: true })).toBeVisible();
    await absent(card.getByText(/your average/), 'G4 old average wording');
    await absent(card.getByText('Projected balance in 12 months', { exact: true }), 'G4 old balance wording');
    await page.mouse.move(0, 0);
    await card.screenshot({ path: info.outputPath('micro-savings-projection.png') });
});

test('G5 rejected valid write preserves the complete draft for retry', async ({ page, request }) => {
    const data = await account(page, request);
    await seedGoals(data);
    const before = await seedPreferences(data, defaultDraft, 'fixture-invalid-theme');
    const controls = await openMicro(page, true);
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);
    await editDraft(controls);
    await controls.buffer.fill('125');
    await watchSuccess(page);
    await controls.save.click();
    await expect(page.getByText('Failed to save settings.', { exact: true })).toBeVisible();
    await settleWrites(page);
    expect(await sawSuccess(page)).toBe(false);
    await expect(controls.buffer).toHaveValue('125');
    await expect(controls.limit).toHaveValue('50');
    await expect(controls.goal).toHaveValue(secondGoal);
    await expectToggle(controls, true);
    expect(await data.get(preferencesPath)).toEqual(before);
});

test('G6 reset changes only the draft and keeps the edited goal', async ({ page, request }) => {
    const data = await account(page, request);
    await seedGoals(data);
    const before = await seedPreferences(data, { ...defaultDraft, targetGoalId: firstGoal });
    const controls = await openMicro(page, true);
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);
    await editDraft(controls);
    await controls.buffer.fill('');
    await controls.configuration.getByRole('button', { name: 'Reset to Default', exact: true }).click();
    await expectToggle(controls, false);
    await expect(controls.limit).toHaveValue('5');
    await expect(controls.buffer).toHaveValue('100');
    await expect(controls.goal).toHaveValue(secondGoal);
    await settleWrites(page);
    expect(await data.get(preferencesPath)).toEqual(before);
    await confirmSave(page, controls);
    await expectSavedDraft(data, before, { ...defaultDraft, targetGoalId: secondGoal });
});

test('D1 records the loaded draft and the result of a buffer-only save', async ({ page, request }) => {
    const data = await account(page, request);
    const seededDraft = { isActive: true, maxDaily: 37, buffer: 275, targetGoalId: secondGoal };
    await seedGoals(data);
    const before = await seedPreferences(data, seededDraft);
    await page.goto('/#/micro-savings');
    await page.reload();
    const controls = microControls(page);
    await expect(controls.save).toBeVisible();
    for (const goal of [firstGoal, secondGoal]) {
        await expect(controls.goal.locator(`option[value="${goal}"]`)).toHaveCount(1);
    }
    expect(await readBrowserPreferences(page, data.uid)).toEqual(before);

    const toggleState = await controls.toggle.getAttribute('aria-checked');
    const displayedDraft = {
        isActive: toggleState === null
            ? (await controls.status.getByText('AI is analyzing your spending patterns', { exact: true }).count()) === 1
            : toggleState === 'true',
        maxDaily: Number(await controls.limit.inputValue()),
        buffer: Number(await controls.buffer.inputValue()),
        targetGoalId: await controls.goal.inputValue(),
    };
    await controls.buffer.fill('300');
    await controls.save.click();
    await expect(controls.success).toBeVisible();
    await settleWrites(page);
    const stored = await data.get(preferencesPath);
    const { microSavings: storedDraft, ...storedUnrelated } = stored;
    const { microSavings: originalDraft, ...originalUnrelated } = before;
    const expectedStored = { ...originalDraft, buffer: 300 };
    console.log('D1 display', JSON.stringify({ expected: seededDraft, actual: displayedDraft }));
    console.log('D1 persistence', JSON.stringify({ expected: expectedStored, actual: storedDraft }));
    expect(storedDraft.buffer).toBe(300);
    expect(storedUnrelated).toEqual(originalUnrelated);
});
