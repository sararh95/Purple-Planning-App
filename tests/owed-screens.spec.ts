import { test, expect, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// H17 / BL-O191. Synthetic emulator data, following only-what-is-owed.spec.ts.
// Run by the coordinator. No amounts are injected into the payment form.
const shot = (page: Page, name: string) => page.screenshot({ path: `audit_evidence/H17/${name}.png`, fullPage: true });
type Data = Awaited<ReturnType<typeof financeEmulator>>;
const card = (page: Page) => page.locator('div.group.relative.overflow-hidden')
    .filter({ has: page.getByRole('heading', { name: /^Store Card/ }) });
const amount = (page: Page) => page.getByRole('dialog').getByPlaceholder('0.00').first();
const tile = (page: Page) => page.getByRole('dialog').locator('button')
    .filter({ has: page.getByText('Store Card', { exact: true }) });

async function seed(data: Data, balance: number, targetPayment?: number) {
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2400 });
    await data.set('accounts/savings', { id: 'savings', name: 'Rainy Day Savings', type: 'savings', balance: 5000 });
    await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 640, rate: 22.99, minPayment: 35, dueDate: 12 });
    await data.set('debts/store', { id: 'store', name: 'Store Card', type: 'credit_card', balance, rate: 26.99,
        minPayment: 25, dueDate: 20, creditLimit: 800, ...(targetPayment ? { targetPayment } : {}) });
}
const balances = async (data: Data) => [
    (await data.get('debts/visa'))?.balance, (await data.get('debts/store'))?.balance,
    (await data.get('accounts/checking'))?.balance, (await data.get('accounts/savings'))?.balance,
];
async function openScreen(page: Page, route: 'expenses' | 'debt') {
    await page.goto(`/#/${route}`);
    await page.reload();
    await expect(card(page)).toHaveCount(1, { timeout: 20000 });
    await expect(card(page)).toBeVisible();
}
async function closeForm(page: Page) {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function openPicker(page: Page, expected: number) {
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Debt', exact: true }).click();
    await expect(tile(page)).toHaveText(`Store Card$${expected}`);
    await tile(page).click();
    await expect(amount(page)).toHaveValue(String(expected));
    await expect(amount(page)).toBeEditable();
}
async function checkUnpaidScreens(page: Page, expected: number) {
    for (const route of ['debt', 'expenses'] as const) {
        await openScreen(page, route);
        // Assert the payment line, not the balance, which was already correct.
        await expect(card(page).getByText('/mo', { exact: true }).locator('..')).toHaveText(`$${expected}/mo`);
    }
    await card(page).getByRole('button', { name: 'Pay Now', exact: true }).click();
    await expect(amount(page)).toHaveValue(String(expected));
    await closeForm(page);
    // Separate route: manually choose Debt on Add Expense, without Pay Now's initial amount.
    await openPicker(page, expected);
}

for (const scenario of [
    { name: 'minimum', balance: 20, targetPayment: undefined, plan: 25 },
    { name: 'small-balance-target', balance: 20, targetPayment: 300, plan: 300 },
    { name: 'target', balance: 220, targetPayment: 300, plan: 300 },
]) {
    test(`H17 ${scenario.name}: face, tile and prefill agree after reload`, async ({ page, request }) => {
        test.setTimeout(180_000);
        await signUp(page, `h17-${scenario.name}`);
        const data = await financeEmulator(page, request);
        await seed(data, scenario.balance, scenario.targetPayment);
        await checkUnpaidScreens(page, scenario.balance);
        await shot(page, `${scenario.name}-01-picker-after-reload`);
        // A person may always enter another amount; selecting again preserves it.
        await amount(page).fill('7.50');
        await tile(page).click();
        await expect(amount(page)).toHaveValue('7.50');
        await closeForm(page);

        // The form's Date month owns its ask. A past month keeps the plan.
        await openPicker(page, scenario.balance);
        const currentDate = await page.getByRole('dialog').locator('input[type="date"]').inputValue();
        const now = new Date();
        const previous = new Date(now.getFullYear(), now.getMonth() - 1, 5);
        const pastDate = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}-05`;
        await page.getByRole('dialog').locator('input[type="date"]').fill(pastDate);
        await expect(tile(page)).toHaveText(`Store Card$${scenario.plan}`);
        await expect(amount(page)).toHaveValue(String(scenario.plan));
        await tile(page).click();
        await expect(amount(page)).toHaveValue(String(scenario.plan));
        await shot(page, `${scenario.name}-02-past-month-plan`);
        await page.getByRole('dialog').locator('input[type="date"]').fill(currentDate);
        await expect(tile(page)).toHaveText(`Store Card$${scenario.balance}`);
        await expect(amount(page)).toHaveValue(String(scenario.balance));
        await tile(page).click();
        await expect(amount(page)).toHaveValue(String(scenario.balance));
        await closeForm(page);
        expect(await balances(data)).toEqual([640, scenario.balance, 2400, 5000]);
        expect(await data.list('transactions')).toHaveLength(0);

        if (scenario.name === 'target') {
            // Pay $100 through the picker, selecting the real funding account and zero interest.
            await openScreen(page, 'expenses');
            await openPicker(page, 220);
            await amount(page).fill('100');
            const dialog = page.getByRole('dialog');
            await dialog.getByPlaceholder('0.00').nth(1).fill('0');
            await dialog.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:checking');
            await dialog.locator('button[type="submit"]').click();
            await expect(dialog).toHaveCount(0, { timeout: 15000 });
            await expect.poll(() => balances(data), { timeout: 30000 }).toEqual([640, 120, 2300, 5000]);
            const rows = await data.list('transactions');
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ amount: 100, principalAmount: 100, linkedDebtId: 'store', sourceAccountId: 'checking' });

            await openScreen(page, 'expenses');
            await expect(card(page).getByText('left', { exact: true }).locator('..')).toHaveText('$120left');
            await expect(card(page).getByText(/\$100 of \$220 paid/)).toBeVisible();
            await card(page).getByRole('button', { name: 'Pay Rest', exact: true }).click();
            await expect(amount(page)).toHaveValue('120');
            await closeForm(page);
            await openPicker(page, 120);
            await shot(page, 'target-03-120-left-after-reload');
            await closeForm(page);
            await openScreen(page, 'debt');
            await expect(card(page).getByText('/mo', { exact: true }).locator('..')).toHaveText('$120/mo');
            await shot(page, 'target-04-debt-face-after-reload');
            expect(await balances(data)).toEqual([640, 120, 2300, 5000]);
            expect(await data.list('transactions')).toHaveLength(1);
        } else {
            await checkUnpaidScreens(page, 20);
            await shot(page, 'minimum-03-picker-after-second-reload');
            await closeForm(page);
            expect(await balances(data)).toEqual([640, 20, 2400, 5000]);
            expect(await data.list('transactions')).toHaveLength(0);
        }
    });
}
