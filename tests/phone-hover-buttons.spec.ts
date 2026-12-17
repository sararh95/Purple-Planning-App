import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

type Fixture = { page: Page; request: APIRequestContext; text?: { name?: string; description?: string } };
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
    const deleteAllocation = row.getByRole('button').filter({ has: page.getByText(icon, { exact: true }) });
    return { row, actions: { 'Delete allocation': deleteAllocation } };
}

const places = {
    invoice: {
        name: 'Income invoice', id: 'income',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-income');
            const invoiceDescription = fixture.text?.description ?? 'Design invoice';
            await data.set('incomeSources/gig', {
                id: 'gig', name: 'Design work', type: 'gig', frequency: 'variable',
                expectedMonthly: 100, receivedThisMonth: 0,
                pendingInvoices: [{
                    id: 'invoice', description: invoiceDescription, amount: 100,
                    dueDate: firstOfThisMonth(), status: 'pending',
                }],
            });
            await page.goto('/#/income');
            const description = page.getByText(invoiceDescription, { exact: true });
            await expect(description).toBeVisible();
            const row = group(page, 'group/inv').filter({ has: description });
            return { row, actions: {
                'Mark Paid': button(row, 'Mark Paid'),
                'Delete Invoice': row.getByTitle('Delete Invoice', { exact: true }),
            } };
        },
    },
    debt: {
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
    snapshot: {
        name: 'Settings snapshot', id: 'snapshot',
        async open(fixture) {
            const { page } = fixture;
            const data = await seedAccount(fixture, 'hover-snapshot');
            const snapshot = { name: 'Monthly backup', ...fixture.text };
            await data.set('snapshots/backup', { id: 'backup', ...snapshot, createdAt: new Date().toISOString() });
            await page.goto('/#/settings');
            const name = page.getByRole('heading', { name: snapshot.name, exact: true });
            await expect(name).toBeVisible();
            const row = group(page).filter({ has: name });
            await expect(row.getByTitle('Restore this version', { exact: true })).toHaveCount(0);
            return { row, actions: { 'Delete snapshot': row.getByTitle('Delete snapshot', { exact: true }) } };
        },
    },
    budget: {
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
    fund: {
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
} satisfies Record<string, Place>;

const actionPlaces = [
    ...Object.values(places),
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

async function checkLongRow({ row, actions }: ActionRow, testInfo: TestInfo, imageName: string) {
    await row.scrollIntoViewIfNeeded();
    await expect.poll(() => row.evaluate(element => {
        const { left, right } = element.getBoundingClientRect();
        const viewport = document.documentElement.clientWidth;
        return Math.ceil(Math.max(0, -left, right - viewport, element.scrollWidth - element.clientWidth));
    }), { message: 'Horizontal overflow of the row and its contents in pixels' }).toBe(0);
    await checkOpacity(actions, 1, 'with long text on touch');
    await checkHitTargets(actions);
    await row.screenshot({ path: testInfo.outputPath(`${imageName}-touch-390.png`) });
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

    for (const place of actionPlaces) {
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

    test('Income invoice with an unbroken description fits both actions', async ({ page, request }, testInfo) => {
        const description = 'WebsiteRedesignAndBrandIdentityProjectInvoice'.repeat(2);
        const invoice = await places.invoice.open({ page, request, text: { description } });
        await checkLongRow(invoice, testInfo, 'long-invoice');
    });

    test('Budget wizard standard row with an unbroken category fits Delete', async ({ page, request }, testInfo) => {
        const layout = wizardLayouts[1];
        const category = 'HouseholdMaintenanceAndEmergencySupplies'.repeat(2);
        await openWizard({ page, request }, layout);
        await addCategory(page, category);
        await checkLongRow(wizardRow(page, category, layout.icon), testInfo, 'long-budget-wizard');
    });

    for (const [field, value] of [
        ['name', 'HouseholdBudgetAndSavingsSnapshot'.repeat(3)],
        ['description', 'MonthlyBackupBeforeUpdatingAllocations'.repeat(3)],
    ] as const) {
        test(`Snapshot with an unbroken ${field} fits Delete`, async ({ page, request }, testInfo) => {
            const snapshot = await places.snapshot.open({ page, request, text: { [field]: value } });
            await expect(snapshot.row.getByText(value, { exact: true })).toBeVisible();
            await checkLongRow(snapshot, testInfo, `long-snapshot-${field}`);
        });
    }

    test('Both debt payment actions have accessible names', async ({ page, request }) => {
        const { actions } = await places.debt.open({ page, request });
        await expect.soft(actions['Edit payment']).toHaveAccessibleName('Edit payment');
        await expect(actions['Delete payment']).toHaveAccessibleName('Delete payment');
    });

    for (const layout of wizardLayouts) {
        test(`Budget wizard ${layout.id} names the allocation in the Delete button`, async ({ page, request }) => {
            await openWizard({ page, request }, layout);
            await addCategory(page, 'Fuel');
            const { actions } = wizardRow(page, 'Fuel', layout.icon);
            await expect(actions['Delete allocation']).toHaveAccessibleName('Delete Fuel');
        });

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
            const cancelledAt = Date.now();
            await expect.poll(async () => {
                expect(await data.list('budgets')).toEqual(before);
                return Date.now() - cancelledAt >= 1000;
            }, { intervals: [100], timeout: 2000 }).toBe(true);
            await deleteFuel.tap();
            await button(dialog, 'Delete Budget').tap();
            await expect(dialog).toBeHidden();
            await expect.poll(() => data.list('budgets')).toEqual(before.filter(row => row.category === 'Food'));
        });
    }
});

test.describe('Desktop with a mouse', () => {
    test.use(mouse);

    for (const place of actionPlaces) {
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
