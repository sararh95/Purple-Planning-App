import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

type Fixture = { page: Page; request: APIRequestContext };
type ActionRow = { row: Locator; actions: Record<string, Locator> };
type Place = {
    name: string;
    id: string;
    open: (fixture: Fixture) => Promise<ActionRow>;
};

const touch = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const mouse = { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const group = (page: Page, name = 'group') => page.locator(`[class~="${name}"]`);
const month = () => firstOfThisMonth().slice(0, 7);

async function seedAccount({ page, request }: Fixture, prefix: string) {
    await signUp(page, prefix);
    return financeEmulator(page, request);
}

async function addCategory(page: Page, name: string) {
    await page.getByRole('button', { name: /Add Category/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('e.g., Groceries, Rent, Entertainment').fill(name);
    await dialog.getByPlaceholder('0.00').fill('100');
    await button(dialog, 'Add Budget').click();
    await expect(dialog).toHaveCount(0);
}

const wizardLayouts = [
    { id: 'envelope', strategy: 'The Envelope System', heading: 'Fill Your Envelopes', icon: 'close' },
    { id: 'standard', strategy: 'Zero-Based Budgeting', heading: 'Give every dollar a job', icon: 'delete' },
];

async function openWizard(fixture: Fixture, layout: typeof wizardLayouts[number]) {
    const { page } = fixture;
    const data = await seedAccount(fixture, `hover-wizard-${layout.id}`);
    await page.goto('/#/budget');
    await page.getByRole('heading', { name: layout.strategy, exact: true }).click();
    await page.getByPlaceholder('Enter amount').fill('2000');
    await button(page, 'Continue to Expenses').click();
    await expect(page.getByRole('heading', { name: layout.heading, exact: true })).toBeVisible();
    return data;
}

function wizardRow(page: Page, category: string, icon: string) {
    const row = group(page).filter({ has: page.getByRole('heading', { name: category, exact: true }) });
    return { row, actions: { 'Delete allocation': button(row, icon) } };
}

const places: Place[] = [
    {
        name: 'Income invoice', id: 'income',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-income');
            await data.set('incomeSources/gig', {
                id: 'gig', name: 'Design work', type: 'gig', frequency: 'variable',
                expectedMonthly: 100, receivedThisMonth: 0,
                pendingInvoices: [{
                    id: 'invoice', description: 'Design invoice', amount: 100,
                    dueDate: firstOfThisMonth(), status: 'pending',
                }],
            });
            await page.goto('/#/income');
            const description = page.getByText('Design invoice', { exact: true });
            await expect(description).toBeVisible();
            const row = group(page, 'group/inv').filter({ has: description });
            return { row, actions: {
                'Mark Paid': button(row, 'Mark Paid'),
                'Delete Invoice': row.getByTitle('Delete Invoice', { exact: true }),
            } };
        },
    },
    {
        name: 'Debt payment history', id: 'debt',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-debt');
            await data.set('debts/card', {
                id: 'card', name: 'Rewards card', type: 'credit_card', balance: 1200,
                rate: 18, minPayment: 35, dueDate: 12,
            });
            await data.set('transactions/payment', {
                id: 'payment', type: 'expense', amount: 35, date: firstOfThisMonth(),
                category: 'Debt', description: 'Card payment', linkedDebtId: 'card',
            });
            await page.goto('/#/expenses');
            await expect(page.getByRole('heading', { name: /^Rewards card/ })).toBeVisible();
            await button(page, 'Recent Activity').click();
            const row = group(page, 'group/tx');
            await expect(row).toContainText('$35');
            const actions = row.getByRole('button');
            await expect(actions).toHaveCount(2);
            return { row, actions: { 'Edit payment': actions.nth(0), 'Delete payment': actions.nth(1) } };
        },
    },
    {
        name: 'Settings snapshot', id: 'snapshot',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-snapshot');
            await data.set('snapshots/backup', { id: 'backup', name: 'Monthly backup', createdAt: new Date().toISOString() });
            await page.goto('/#/settings');
            const name = page.getByRole('heading', { name: 'Monthly backup', exact: true });
            await expect(name).toBeVisible();
            const row = group(page).filter({ has: name });
            await expect(row.getByTitle('Restore this version', { exact: true })).toHaveCount(0);
            return { row, actions: { 'Delete snapshot': row.getByTitle('Delete snapshot', { exact: true }) } };
        },
    },
    {
        name: 'Budget dashboard row', id: 'budget',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-budget');
            await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
            await data.set('budgets/groceries', {
                id: 'groceries', category: 'Groceries', month: month(), limit: 100, spent: 0, type: 'need',
            });
            await page.goto('/#/budget');
            const name = page.getByText('Groceries', { exact: true });
            await expect(name).toBeVisible();
            const row = group(page).filter({ has: name });
            return { row, actions: {
                'Edit Budget': row.getByTitle('Edit Budget', { exact: true }),
                'Delete Budget': row.getByTitle('Delete Budget', { exact: true }),
            } };
        },
    },
    {
        name: 'Planning sinking fund', id: 'fund',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-fund');
            await data.set('goals/trip', {
                id: 'trip', name: 'Weekend trip', targetAmount: 1200, savedAmount: 300,
                deadline: firstOfThisMonth(), monthlyContribution: 50, icon: 'savings', color: 'text-purple-500',
            });
            await page.goto('/#/planning');
            const name = page.getByRole('heading', { name: 'Weekend trip', exact: true });
            await expect(name).toBeVisible();
            const row = group(page).filter({ has: name });
            return { row, actions: { 'Edit fund': button(row, 'Edit Weekend trip') } };
        },
    },
    ...wizardLayouts.map((layout): Place => ({
        name: `Budget wizard ${layout.id} row`, id: `wizard-${layout.id}`,
        async open(fixture) {
            await openWizard(fixture, layout);
            await addCategory(fixture.page, 'Fuel');
            return wizardRow(fixture.page, 'Fuel', layout.icon);
        },
    })),
];

function effectiveOpacity(element: HTMLElement) {
    let opacity = 1;
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        opacity *= Number(getComputedStyle(node).opacity);
        if (node === document.body) break;
    }
    return opacity;
}

async function checkOpacity(actions: ActionRow['actions'], opacity: 0 | 1, state: string) {
    for (const [name, action] of Object.entries(actions)) {
        await expect.poll(() => action.evaluate(effectiveOpacity), {
            message: `${name} effective opacity ${state}`,
        }).toBe(opacity);
    }
}

async function checkHitTargets(actions: ActionRow['actions']) {
    for (const [name, action] of Object.entries(actions)) {
        await action.scrollIntoViewIfNeeded();
        await expect.poll(() => action.evaluate(element => {
            const { left, right, top, width, height } = element.getBoundingClientRect();
            return {
                rendered: width > 0 && height > 0,
                contained: left >= 0 && right <= document.documentElement.clientWidth,
                hittable: element.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
            };
        }), { message: `${name} fits and receives input` }).toEqual({ rendered: true, contained: true, hittable: true });
    }
}

async function tabTo(page: Page, action: Locator) {
    const focusableCount = await page.locator('a[href], button, input, select, textarea, [tabindex]').count();
    for (let step = 0; step <= focusableCount; step++) {
        await page.keyboard.press('Tab');
        if (await action.evaluate(element => element === document.activeElement)) return;
    }
    await expect(action, 'Tab reaches the action').toBeFocused();
}

test.describe('Touch without hover', () => {
    test.use(touch);

    for (const place of places) {
        test(`${place.name} actions are visible without focus`, async ({ page, request }, testInfo) => {
            const { row, actions } = await place.open({ page, request });
            expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
            await row.scrollIntoViewIfNeeded();
            await page.mouse.move(0, 0);
            expect(await row.evaluate(element => element.matches(':hover')), 'Pointer stays outside the touch row').toBe(false);
            expect(await row.evaluate(element => element.matches(':focus-within')), 'Touch row has no focused action').toBe(false);
            await checkOpacity(actions, 1, 'on touch');
            await checkHitTargets(actions);
            await row.screenshot({ path: testInfo.outputPath(`${place.id}-touch-390.png`) });
        });
    }

    for (const layout of wizardLayouts) {
        test(`Budget wizard ${layout.id} asks before deleting only the selected saved allocation`, async ({ page, request }) => {
            const data = await openWizard({ page, request }, layout);
            await addCategory(page, 'Fuel');
            await addCategory(page, 'Food');
            const before = await data.list('budgets');
            expect(before.map(row => row.category).sort()).toEqual(['Food', 'Fuel']);
            const deleteFuel = wizardRow(page, 'Fuel', layout.icon).actions['Delete allocation'];
            const dialog = page.getByRole('dialog', { name: 'Delete Budget Category?' });
            await deleteFuel.tap();
            let outcome = '';
            await expect.poll(async () => {
                if (await dialog.isVisible()) outcome = 'confirmation shown';
                else if ((await data.list('budgets')).length === 1) outcome = 'allocation deleted immediately';
                return outcome;
            }).not.toBe('');
            expect(outcome).toBe('confirmation shown');
            await expect(dialog.getByText('Delete Fuel? This cannot be undone.', { exact: true })).toBeVisible();
            expect(await data.list('budgets')).toEqual(before);
            await button(dialog, 'Cancel').tap();
            await expect(dialog).toBeHidden();
            expect(await data.list('budgets')).toEqual(before);
            await deleteFuel.tap();
            await button(dialog, 'Delete Budget').tap();
            await expect(dialog).toBeHidden();
            await expect.poll(() => data.list('budgets')).toEqual(before.filter(row => row.category === 'Food'));
        });
    }
});

test.describe('Desktop with a mouse', () => {
    test.use(mouse);

    for (const place of places) {
        test(`${place.name} actions are hidden until row hover`, async ({ page, request }, testInfo) => {
            const { row, actions } = await place.open({ page, request });
            expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(true);
            await page.mouse.move(0, 0);
            await row.scrollIntoViewIfNeeded();
            expect(await row.evaluate(element => element.matches(':hover, :focus-within'))).toBe(false);
            await checkOpacity(actions, 0, 'before hover');
            await row.screenshot({ path: testInfo.outputPath(`${place.id}-mouse-1280.png`) });
            await row.hover();
            await checkOpacity(actions, 1, 'after hover');
            await checkHitTargets(actions);
        });

        test(`${place.name} actions become visible when reached with Tab`, async ({ page, request }) => {
            const { row, actions } = await place.open({ page, request });
            await page.mouse.move(0, 0);
            for (const action of Object.values(actions)) {
                await tabTo(page, action);
                expect(await row.evaluate(element => element.matches(':hover'))).toBe(false);
                await checkOpacity(actions, 1, 'with keyboard focus');
                await checkHitTargets(actions);
                await expect(action).toBeFocused();
            }
        });
    }
});
