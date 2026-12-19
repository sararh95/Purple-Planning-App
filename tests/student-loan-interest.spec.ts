import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const yesterday = '2026-12-18';
const today = '2026-12-19';
const tomorrow = '2026-12-20';
type FinanceData = Awaited<ReturnType<typeof financeEmulator>>;

test.use({ locale: 'en-US', timezoneId: 'America/Los_Angeles' });
test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${today}T12:00:00-08:00`));
});

function studentLoan(id: string, name: string, balance: number, rate = 5, status = 'in_school', lastInterestDate = today) {
    return {
        id, name, type: 'student_loan', balance, rate, minPayment: 0, dueDate: 15, frequency: 'monthly',
        studentLoanDetails: { disbursementDate: '2026-12-17', status, lastInterestDate },
    };
}

function cardHeader(page: Page, name: string) {
    return page.getByRole('heading', { name, exact: true }).locator('../../..');
}

async function expectCardBalance(page: Page, name: string, balance: string, screen: string) {
    const amount = cardHeader(page, name).locator('div.text-xl');
    await expect(amount).toBeVisible();
    expect.soft(await amount.innerText(), `${screen}, ${name}`).toBe(balance);
}

async function expectAccrual(data: FinanceData, id: string, date: string, balance: number) {
    let savedBalance: unknown;
    await expect.poll(async () => {
        const stored = await data.get(`debts/${id}`);
        savedBalance = stored?.balance;
        return stored?.studentLoanDetails?.lastInterestDate;
    }, { message: `${id} interest date`, timeout: 20000 }).toBe(date);
    expect.soft(savedBalance, `${id} stored balance on ${date}`).toBe(balance);
}

test('DB-8 saves one rounded ending balance per day and drops fractional cents', async ({ page, request }) => {
    await signUp(page, 'loan-interest');
    const data = await financeEmulator(page, request);
    const cases = [
        { loan: studentLoan('school', 'In School Loan', 1000, 5, 'in_school', yesterday), expected: 1000.14 },
        { loan: studentLoan('grace', 'Grace Loan', 100, 5, 'grace', yesterday), expected: 100.01 },
        { loan: studentLoan('low-rate', 'Low Rate Loan', 100, 1, 'in_school', yesterday), expected: 100 },
        { loan: studentLoan('half-cent', 'Half Cent Loan', 2226.50, 5, 'in_school', yesterday), expected: 2226.81 },
        { loan: studentLoan('older', 'Older Fractional Loan', 100.003, 1, 'in_school', yesterday), expected: 100.01 },
        { loan: studentLoan('sum-tie', 'Half Cent After Addition', 496.4, 6.25, 'in_school', yesterday), expected: 496.49 },
        { loan: studentLoan('below-tie', 'Below Half Cent', 496.3999999999999, 6.25, 'in_school', yesterday), expected: 496.48 },
        { loan: studentLoan('above-tie', 'Above Half Cent', 496.4000000000001, 6.25, 'in_school', yesterday), expected: 496.49 },
    ];
    for (const { loan } of cases) await data.set(`debts/${loan.id}`, loan);
    await page.goto('/#/debt');
    await page.reload();
    for (const { loan, expected } of cases) await expectAccrual(data, loan.id, today, expected);

    await page.reload();
    for (const { loan, expected } of cases) {
        await expect(cardHeader(page, loan.name)).toBeVisible();
        const stored = await data.get(`debts/${loan.id}`);
        expect.soft(stored.balance, `${loan.id} balance after reload`).toBe(expected);
        expect(stored.studentLoanDetails.lastInterestDate).toBe(today);
    }

    await page.clock.setFixedTime(new Date(`${tomorrow}T12:00:00-08:00`));
    await page.reload();
    await expectAccrual(data, 'low-rate', tomorrow, 100);
});

test('DB-8 shows two decimals on the cards and Attack Plan while keeping older balances in storage', async ({ page, request }, testInfo) => {
    await signUp(page, 'loan-display');
    const data = await financeEmulator(page, request);
    const cases = [
        { loan: studentLoan('fractional', 'Already Checked Loan', 1000.137), shown: '$1,000.14' },
        { loan: studentLoan('whole', 'Whole Dollar Loan', 1000), shown: '$1,000.00' },
        { loan: studentLoan('paid', 'Loan in Repayment', 9900, 5, 'repayment'), shown: '$9,900.00' },
    ];
    for (const { loan } of cases) await data.set(`debts/${loan.id}`, loan);

    await page.goto('/#/debt');
    const attackPlan = page.getByRole('heading', { name: /Attack Plan/ }).locator('..');
    for (const load of ['first load', 'reload']) {
        if (load === 'reload') await page.reload();
        for (const { loan, shown } of cases) {
            await expectCardBalance(page, loan.name, shown, `Debt Manager ${load}`);
            if (loan.studentLoanDetails.status !== 'repayment') {
                await expect(page.getByText(`${loan.name} is left out of this forecast because it is in school or in grace.`).first()).toBeVisible();
                continue;
            }
            const rowAmount = attackPlan.getByText(loan.name, { exact: true }).locator('xpath=following-sibling::div[1]');
            await expect(rowAmount).toBeVisible();
            expect.soft(await rowAmount.innerText(), `Attack Plan ${load}, ${loan.name}`).toBe(`${shown} • ${loan.rate}% APR`);
        }
    }
    await page.screenshot({ path: testInfo.outputPath('debt-manager.png'), fullPage: true });

    await page.goto('/#/expenses');
    for (const load of ['first load', 'reload']) {
        if (load === 'reload') await page.reload();
        for (const { loan, shown } of cases) await expectCardBalance(page, loan.name, shown, `Expenses ${load}`);
    }
    await page.screenshot({ path: testInfo.outputPath('expenses.png'), fullPage: true });

    for (const { loan } of cases) {
        const stored = await data.get(`debts/${loan.id}`);
        expect(stored.balance, loan.name).toBe(loan.balance);
        expect(stored.studentLoanDetails.lastInterestDate, loan.name).toBe(today);
    }
});

test('DB-8 keeps the existing interest eligibility, date fallback, and card labels', async ({ page, request }) => {
    await signUp(page, 'loan-interest-guards');
    const data = await financeEmulator(page, request);
    const unchanged = [
        studentLoan('checked', 'Checked Today', 1000),
        studentLoan('future', 'Future Check', 222.137, 5, 'in_school', tomorrow),
        studentLoan('repayment', 'In Repayment', 333.137, 5, 'repayment', yesterday),
        { ...studentLoan('no-dates', 'No Interest Dates', 444.137), studentLoanDetails: { status: 'in_school' } },
    ];
    const fallback = {
        ...studentLoan('use-disbursement', 'Use Disbursement Date', 365),
        studentLoanDetails: { status: 'in_school', disbursementDate: '2026-12-17' },
    };
    const missing = { id: 'missing', name: 'Missing Balance', type: 'student_loan', rate: 5, minPayment: 0 };
    const card = { id: 'card', name: 'Whole Dollar Card', type: 'credit_card', balance: 1000, rate: 5, minPayment: 0 };
    const cardCredit = { ...card, id: 'card-credit', name: 'Card Credit', balance: -50 };
    for (const debt of [...unchanged, fallback, missing, card, cardCredit]) await data.set(`debts/${debt.id}`, debt);

    await page.goto('/#/debt');
    await page.reload();
    await expectAccrual(data, fallback.id, today, 365.10);
    for (const loan of unchanged) {
        const stored = await data.get(`debts/${loan.id}`);
        expect(stored.balance, loan.name).toBe(loan.balance);
        expect(stored.studentLoanDetails, loan.name).toEqual(loan.studentLoanDetails);
    }
    await expect(cardHeader(page, 'Checked Today').getByText('$4.17/mo interest', { exact: true })).toBeVisible();
    await expectCardBalance(page, missing.name, 'Balance unavailable', 'Debt Manager');
    await expectCardBalance(page, card.name, '$1,000', 'Debt Manager');
    await expectCardBalance(page, cardCredit.name, '$50 credit', 'Debt Manager');
});

test('DB-8 shows a student loan credit with two decimal places', async ({ page, request }) => {
    await signUp(page, 'loan-credit-display');
    const data = await financeEmulator(page, request);
    const credit = studentLoan('loan-credit', 'Student Loan Credit', -12);
    await data.set(`debts/${credit.id}`, credit);
    await page.goto('/#/debt');
    await expectCardBalance(page, credit.name, '$12.00 credit', 'Debt Manager');
    await page.goto('/#/expenses');
    await expectCardBalance(page, credit.name, '$12.00 credit', 'Expenses');
});
