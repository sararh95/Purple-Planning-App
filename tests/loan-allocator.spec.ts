import { test, expect, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// BL-O203/204 regressions, copied from the coordinator's J3 hunt.
// Synthetic emulator data only. The coordinator runs this browser spec.
const picker = (page: Page) => page.locator('select').filter({ has: page.locator('option', { hasText: '-- Choose a Loan --' }) });

async function openAllocator(page: Page) {
    await page.goto('/#/planning');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Student Loan Allocator' })).toBeVisible({ timeout: 20000 });
    await expect(picker(page).locator('option', { hasText: 'State Loan' })).toHaveCount(1, { timeout: 20000 });
}

async function chooseLoan(page: Page) {
    await picker(page).selectOption('loan');
    const start = await page.evaluate(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    });
    const [year, month] = start.split('-').map(Number);
    const endDate = new Date(year, month + 2, 1);
    const end = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}`;
    await page.getByLabel('Start Month').fill(start);
    await page.getByLabel('End Month').fill(end);
}

async function allocate(page: Page, amount?: string) {
    await chooseLoan(page);
    if (amount !== undefined) await page.getByLabel('Amount to allocate').fill(amount);
    await page.getByRole('button', { name: 'Confirm Allocation' }).click();
    await expect(page.getByText('Loan allocated and income scheduled!').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toHaveCount(0);
}

test('BL-O203: a fully allocated $10,000 loan refuses a second confirmation, including after reload', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j3-f1');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'State Loan', type: 'student_loan', balance: 10000, rate: 6, minPayment: 200, dueDate: 15,
        studentLoanDetails: { status: 'in_school' } });
    await openAllocator(page);
    await allocate(page);
    await chooseLoan(page);
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toBeDisabled();
    await expect(page.getByText('This loan has no money left to allocate.')).toBeVisible();
    await expect(page.getByLabel('Amount to allocate')).toHaveValue('0');
    await page.reload();
    await chooseLoan(page);
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toBeDisabled();
    await expect.poll(async () => (await data.list('transactions')).length).toBe(4);
    const rows = (await data.list('transactions')).filter((row: any) => row.category === 'Student Loan Income');
    const total = rows.reduce((sum: number, row: any) => sum + row.amount, 0);
    const loan = await data.get('debts/loan');
    await page.screenshot({ path: 'audit_evidence/BL-O203/refused-second-allocation.png' });
    await page.goto('/#/income');
    await page.screenshot({ path: 'audit_evidence/BL-O203/income.png' });
    expect(loan?.balance).toBe(10000);
    expect(rows).toHaveLength(4);
    expect(total).toBe(10000);
    expect(await data.list('loanAllocations')).toHaveLength(1);
});

test('BL-O204: interest owed is excluded from the $2,475 stipend and saved income', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j3-f2');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'State Loan', type: 'student_loan', balance: 10100, rate: 6, minPayment: 200, dueDate: 15,
        studentLoanDetails: { status: 'in_school', originalPrincipal: 10000, originationFee: 100 } });
    await openAllocator(page);
    await chooseLoan(page);
    const stipend = page.getByText(/\/mo$/).first();
    await expect(stipend).toBeVisible();
    await page.screenshot({ path: 'audit_evidence/BL-O204/principal-preview.png' });
    await expect(stipend).toHaveText('$2,475.00/mo');
    await page.getByRole('button', { name: 'Confirm Allocation' }).click();
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toHaveCount(0);
    await page.reload();
    await chooseLoan(page);
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toBeDisabled();
    const rows = (await data.list('transactions')).filter((row: any) => row.category === 'Student Loan Income');
    expect(rows.map((row: any) => row.amount)).toEqual([2475, 2475, 2475, 2475]);
    expect((await data.get('debts/loan'))?.balance).toBe(10100);
});

test('BL-O203: a $4,000 split leaves $6,000 and both allocations use exactly $10,000', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'loan-split');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'State Loan', type: 'student_loan', balance: 10000,
        rate: 6, minPayment: 200, dueDate: 15, studentLoanDetails: { status: 'in_school' } });
    await openAllocator(page);
    await allocate(page, '4000');
    await chooseLoan(page);
    await expect(page.getByLabel('Amount to allocate')).toHaveValue('6000');
    await expect(page.getByText('$1,500.00/mo')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm Allocation' }).click();
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toHaveCount(0);
    await page.reload();
    await chooseLoan(page);
    await expect(page.getByLabel('Amount to allocate')).toHaveValue('0');
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toBeDisabled();
    await expect.poll(async () => (await data.list('transactions')).length).toBe(8);
    const rows = (await data.list('transactions')).filter((row: any) => row.category === 'Student Loan Income');
    expect(rows.reduce((sum: number, row: any) => sum + Math.round(row.amount * 100), 0)).toBe(1000000);
    expect(await data.list('loanAllocations')).toHaveLength(2);
    expect((await data.get('debts/loan'))?.balance).toBe(10000);
    await page.screenshot({ path: 'audit_evidence/BL-O203/whole-loan-split.png' });
});

test('BL-O203: editing $1,000 of allocated income to $7,000 leaves no room for another $6,000', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'loan-edit-income');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'State Loan', type: 'student_loan', balance: 10000,
        rate: 6, minPayment: 200, dueDate: 15, studentLoanDetails: { status: 'in_school' } });
    await openAllocator(page);
    await allocate(page, '4000');
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'This Month', exact: true }).click();
    await page.getByRole('button', { name: 'All Time', exact: true }).click();
    const row = page.getByText(/^State Loan Disbursement \(/).first().locator('../..');
    await row.locator('[data-menu] > button').click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('dialog').getByPlaceholder('0.00', { exact: true }).first().fill('7000');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(async () => (await data.list('transactions')).reduce((sum: number, row: any) => sum + row.amount, 0)).toBe(10000);
    await openAllocator(page);
    await chooseLoan(page);
    await expect(page.getByLabel('Amount to allocate')).toHaveValue('0');
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toBeDisabled();
    await expect(page.getByText('This loan has no money left to allocate.')).toBeVisible();
    expect(await data.list('loanAllocations')).toHaveLength(1);
    await page.screenshot({ path: 'audit_evidence/BL-O203/edited-income-cap.png' });
});

test('BL-O203: deleting every allocated income row restores $10,000 after reload and permits reallocation', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'loan-delete-income');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'State Loan', type: 'student_loan', balance: 10000,
        rate: 6, minPayment: 200, dueDate: 15, studentLoanDetails: { status: 'in_school' } });
    await openAllocator(page);
    await allocate(page);
    const history = await data.list('loanAllocations');
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'This Month', exact: true }).click();
    await page.getByRole('button', { name: 'All Time', exact: true }).click();
    for (let i = 0; i < 4; i++) {
        const row = page.getByText(/^State Loan Disbursement \(/).first().locator('../..');
        await row.locator('[data-menu] > button').click();
        page.once('dialog', dialog => dialog.accept());
        await page.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect.poll(async () => (await data.list('transactions')).length).toBe(3 - i);
    }
    await openAllocator(page);
    await chooseLoan(page);
    await expect(page.getByLabel('Amount to allocate')).toHaveValue('10000');
    await expect(page.getByRole('button', { name: 'Confirm Allocation' })).toBeEnabled();
    await allocate(page);
    await page.reload();
    await chooseLoan(page);
    await expect(page.getByLabel('Amount to allocate')).toHaveValue('0');
    const rows = await data.list('transactions');
    expect(rows).toHaveLength(4);
    expect(rows.reduce((sum: number, row: any) => sum + Math.round(row.amount * 100), 0)).toBe(1000000);
    expect(await data.list('loanAllocations')).toHaveLength(2);
    expect(await data.list('loanAllocations')).toEqual(expect.arrayContaining(history));
    await page.screenshot({ path: 'audit_evidence/BL-O203/deleted-income-reallocated.png' });
});
