import { describe, it, expect } from 'vitest';
import {
    futureBalanceProblem,
    movesBalance,
    FUTURE_EXPENSE_MESSAGE,
    FUTURE_INCOME_MESSAGE,
    FUTURE_DEBT_PAYMENT_MESSAGE,
    type FutureBalanceRow,
} from '../futureDate';

const TODAY = '2026-12-26';
const YESTERDAY = '2026-12-25';
const TOMORROW = '2026-12-27';
const LATER = '2027-01-05';
const EVEN_LATER = '2027-01-12';

describe('futureDate — rule 1: which rows move a balance', () => {
    const movingCases: Array<[string, FutureBalanceRow, string]> = [
        ['expense with sourceAccountId', { type: 'expense', date: TOMORROW, amount: 100, sourceAccountId: 'checking' }, FUTURE_EXPENSE_MESSAGE],
        ['income with sourceAccountId', { type: 'income', date: TOMORROW, amount: 500, sourceAccountId: 'checking' }, FUTURE_INCOME_MESSAGE],
        ['expense with sourceDebtId', { type: 'expense', date: TOMORROW, amount: 45, sourceDebtId: 'card-1' }, FUTURE_EXPENSE_MESSAGE],
        ['income with sourceDebtId (card refund)', { type: 'income', date: TOMORROW, amount: 45, sourceDebtId: 'card-1' }, FUTURE_INCOME_MESSAGE],
        ['expense with linkedDebtId only', { type: 'expense', date: TOMORROW, amount: 80, linkedDebtId: 'card-1' }, FUTURE_DEBT_PAYMENT_MESSAGE],
        ['expense with linkedDebtId and sourceAccountId', { type: 'expense', date: TOMORROW, amount: 80, linkedDebtId: 'card-1', sourceAccountId: 'checking' }, FUTURE_DEBT_PAYMENT_MESSAGE],
        ['plan refund transfer with amount 0', { type: 'transfer', date: TOMORROW, amount: 0, linkedDebtId: 'bnpl-1', linkedPlanId: 'plan-1', isPlanRefund: true }, FUTURE_DEBT_PAYMENT_MESSAGE],
        ['plan refund income with sourceAccountId', { type: 'income', date: TOMORROW, amount: 25, linkedDebtId: 'bnpl-1', linkedPlanId: 'plan-1', sourceAccountId: 'checking', isPlanRefund: true }, FUTURE_DEBT_PAYMENT_MESSAGE],
    ];

    for (const [name, row, expected] of movingCases) {
        it(`refuses future ${name}`, () => {
            expect(movesBalance(row)).toBe(true);
            expect(futureBalanceProblem(row, TODAY)).toBe(expected);
        });
    }

    const nonMovingCases: Array<[string, FutureBalanceRow]> = [
        ['income with only linkedDebtId (loan allocation)', { type: 'income', date: LATER, amount: 900, linkedDebtId: 'student-loan-1' }],
        ['transfer with only linkedDebtId', { type: 'transfer', date: LATER, amount: 100, linkedDebtId: 'loan-1' }],
        ['plain expense with no link', { type: 'expense', date: LATER, amount: 50 }],
        ['Emergency Dip row with no link', { type: 'expense', date: LATER, amount: 120 }],
        ['plain income with no link', { type: 'income', date: LATER, amount: 300 }],
        ['row with empty-string link fields', { type: 'expense', date: LATER, amount: 50, sourceAccountId: '', sourceDebtId: '', linkedDebtId: '' }],
    ];

    for (const [name, row] of nonMovingCases) {
        it(`allows future ${name}`, () => {
            expect(movesBalance(row)).toBe(false);
            expect(futureBalanceProblem(row, TODAY)).toBeNull();
        });
    }
});

describe('futureDate — rule 2: date boundary against today', () => {
    it('allows a balance-moving row dated today', () => {
        expect(futureBalanceProblem({ type: 'expense', date: TODAY, amount: 100, sourceAccountId: 'checking' }, TODAY)).toBeNull();
        expect(futureBalanceProblem({ type: 'income', date: TODAY, amount: 500, sourceAccountId: 'checking' }, TODAY)).toBeNull();
        expect(futureBalanceProblem({ type: 'expense', date: TODAY, amount: 75, linkedDebtId: 'card-1' }, TODAY)).toBeNull();
    });

    it('allows a balance-moving row dated before today', () => {
        expect(futureBalanceProblem({ type: 'expense', date: YESTERDAY, amount: 100, sourceAccountId: 'checking' }, TODAY)).toBeNull();
    });

    it('refuses a balance-moving row dated one day after today', () => {
        expect(futureBalanceProblem({ type: 'expense', date: TOMORROW, amount: 100, sourceAccountId: 'checking' }, TODAY)).toBe(FUTURE_EXPENSE_MESSAGE);
    });

    it('refuses across a year boundary', () => {
        expect(futureBalanceProblem({ type: 'expense', date: '2027-01-01', amount: 100, sourceAccountId: 'checking' }, '2026-12-31')).toBe(FUTURE_EXPENSE_MESSAGE);
    });

    it('returns null when date or today is blank or malformed', () => {
        expect(futureBalanceProblem({ type: 'expense', date: '', amount: 100, sourceAccountId: 'checking' }, TODAY)).toBeNull();
        expect(futureBalanceProblem({ type: 'expense', date: 'not-a-date', amount: 100, sourceAccountId: 'checking' }, TODAY)).toBeNull();
        expect(futureBalanceProblem({ type: 'expense', date: TOMORROW, amount: 100, sourceAccountId: 'checking' }, '')).toBeNull();
    });
});

describe('futureDate — rule 4: editing stored future rows', () => {
    const storedExpense: FutureBalanceRow = {
        type: 'expense',
        date: LATER,
        amount: 1000,
        sourceAccountId: 'checking',
    };
    const storedDebtPayment: FutureBalanceRow = {
        type: 'expense',
        date: LATER,
        amount: 200,
        principalAmount: 170,
        linkedDebtId: 'card-1',
        sourceAccountId: 'checking',
    };
    const storedPlainFuture: FutureBalanceRow = {
        type: 'expense',
        date: LATER,
        amount: 60,
    };

    it('allows moving a stored future row to today or earlier (even with other changes)', () => {
        expect(futureBalanceProblem({ ...storedExpense, date: TODAY, amount: 1100 }, TODAY, storedExpense)).toBeNull();
        expect(futureBalanceProblem({ ...storedExpense, date: YESTERDAY }, TODAY, storedExpense)).toBeNull();
    });

    it('allows clearing the account, card or debt link on a stored future row', () => {
        expect(futureBalanceProblem({ ...storedExpense, sourceAccountId: undefined }, TODAY, storedExpense)).toBeNull();
        const storedCard = { type: 'expense', date: LATER, amount: 50, sourceDebtId: 'card-1' };
        expect(futureBalanceProblem({ ...storedCard, sourceDebtId: undefined }, TODAY, storedCard)).toBeNull();
        const storedDebtOnly = { type: 'expense', date: LATER, amount: 80, linkedDebtId: 'card-1' };
        expect(futureBalanceProblem({ ...storedDebtOnly, linkedDebtId: undefined }, TODAY, storedDebtOnly)).toBeNull();
    });

    it('allows clearing one of two links while the other one stays', () => {
        expect(futureBalanceProblem({ ...storedDebtPayment, sourceAccountId: undefined }, TODAY, storedDebtPayment)).toBeNull();
        expect(futureBalanceProblem({ ...storedDebtPayment, linkedDebtId: undefined, principalAmount: undefined }, TODAY, storedDebtPayment)).toBeNull();
        const paidByCard: FutureBalanceRow = { type: 'expense', date: LATER, amount: 90, linkedDebtId: 'loan-1', sourceDebtId: 'card-1' };
        expect(futureBalanceProblem({ ...paidByCard, sourceDebtId: undefined, principalAmount: 90 }, TODAY, paidByCard)).toBeNull();
        // Clearing one link is no way to change the amount or to bring in another account.
        expect(futureBalanceProblem({ ...storedDebtPayment, sourceAccountId: undefined, amount: 210 }, TODAY, storedDebtPayment)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
        expect(futureBalanceProblem({ ...storedDebtPayment, linkedDebtId: undefined, sourceAccountId: 'savings' }, TODAY, storedDebtPayment)).toBe(FUTURE_EXPENSE_MESSAGE);
    });

    it('compares amounts in whole cents, as the server does', () => {
        const stored: FutureBalanceRow = { ...storedExpense, amount: 10.0049999999 };
        expect(futureBalanceProblem({ ...stored, amount: 10.0050000001 }, TODAY, stored)).toBe(FUTURE_EXPENSE_MESSAGE);
        expect(futureBalanceProblem({ ...storedExpense, amount: 0.1 + 0.2 }, TODAY, { ...storedExpense, amount: 0.3 })).toBeNull();
    });

    it('says what to do in the words of the sheet', () => {
        const start = 'This date is in the future. Saving it now would change your balance today. Choose today or an earlier date';
        expect(FUTURE_EXPENSE_MESSAGE).toBe(`${start}, choose no account, or add it as an upcoming bill in Subscriptions.`);
        expect(FUTURE_INCOME_MESSAGE).toBe(`${start}, choose no account, or add it as an expected invoice on the Income page.`);
        expect(FUTURE_DEBT_PAYMENT_MESSAGE).toBe(`${start}.`);
    });

    it('allows changing only text, category or isRecurring on a stored future row', () => {
        // Non-balance fields are not part of FutureBalanceRow, so the merged balance fields match `before`.
        const text = { category: 'Food', description: 'New words', isRecurring: true };
        expect(futureBalanceProblem({ ...storedExpense, ...text }, TODAY, storedExpense)).toBeNull();
        expect(futureBalanceProblem({ ...storedDebtPayment }, TODAY, storedDebtPayment)).toBeNull();
    });

    it('allows a text-only edit on a stored future debt payment whose principalAmount was omitted', () => {
        const beforeWithoutPrincipal: FutureBalanceRow = { type: 'expense', date: LATER, amount: 100, linkedDebtId: 'card-1' };
        const mergedWithFullPrincipal: FutureBalanceRow = { ...beforeWithoutPrincipal, principalAmount: 100 };
        expect(futureBalanceProblem(mergedWithFullPrincipal, TODAY, beforeWithoutPrincipal)).toBeNull();
    });

    it('refuses changing amount on a stored future row while date stays in the future', () => {
        expect(futureBalanceProblem({ ...storedExpense, amount: 1050 }, TODAY, storedExpense)).toBe(FUTURE_EXPENSE_MESSAGE);
    });

    it('refuses changing principalAmount on a stored future row while date stays in the future', () => {
        expect(futureBalanceProblem({ ...storedDebtPayment, principalAmount: 180 }, TODAY, storedDebtPayment)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
        expect(futureBalanceProblem({ ...storedDebtPayment, principalAmount: undefined }, TODAY, storedDebtPayment)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
        const beforeWithoutPrincipal: FutureBalanceRow = { type: 'expense', date: LATER, amount: 100, linkedDebtId: 'card-1' };
        expect(futureBalanceProblem({ ...beforeWithoutPrincipal, principalAmount: 85 }, TODAY, beforeWithoutPrincipal)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
    });

    it('refuses switching to another account, card or debt on a stored future row', () => {
        expect(futureBalanceProblem({ ...storedExpense, sourceAccountId: 'savings' }, TODAY, storedExpense)).toBe(FUTURE_EXPENSE_MESSAGE);
        expect(futureBalanceProblem({ ...storedExpense, sourceAccountId: undefined, sourceDebtId: 'card-1' }, TODAY, storedExpense)).toBe(FUTURE_EXPENSE_MESSAGE);
        expect(futureBalanceProblem({ ...storedDebtPayment, linkedDebtId: 'card-2' }, TODAY, storedDebtPayment)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
    });

    it('refuses adding an account, card or debt link to a stored future row', () => {
        expect(futureBalanceProblem({ ...storedPlainFuture, sourceAccountId: 'checking' }, TODAY, storedPlainFuture)).toBe(FUTURE_EXPENSE_MESSAGE);
        expect(futureBalanceProblem({ ...storedPlainFuture, sourceDebtId: 'card-1' }, TODAY, storedPlainFuture)).toBe(FUTURE_EXPENSE_MESSAGE);
        expect(futureBalanceProblem({ ...storedPlainFuture, linkedDebtId: 'card-1' }, TODAY, storedPlainFuture)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
        const loanAlloc: FutureBalanceRow = { type: 'income', date: LATER, amount: 500, linkedDebtId: 'loan-1' };
        expect(futureBalanceProblem({ ...loanAlloc, sourceAccountId: 'checking' }, TODAY, loanAlloc)).toBe(FUTURE_INCOME_MESSAGE);
        const debtNoAccount: FutureBalanceRow = { type: 'expense', date: LATER, amount: 80, linkedDebtId: 'card-1' };
        expect(futureBalanceProblem({ ...debtNoAccount, sourceAccountId: 'checking' }, TODAY, debtNoAccount)).toBe(FUTURE_DEBT_PAYMENT_MESSAGE);
    });

    it('refuses moving a stored future row to another future date', () => {
        expect(futureBalanceProblem({ ...storedExpense, date: EVEN_LATER }, TODAY, storedExpense)).toBe(FUTURE_EXPENSE_MESSAGE);
    });

    it('refuses moving a past or today balance-moving row into the future', () => {
        const storedToday: FutureBalanceRow = { type: 'expense', date: TODAY, amount: 100, sourceAccountId: 'checking' };
        expect(futureBalanceProblem({ ...storedToday, date: TOMORROW }, TODAY, storedToday)).toBe(FUTURE_EXPENSE_MESSAGE);
    });

    it('refuses changing type on a stored future row with an account', () => {
        expect(futureBalanceProblem({ ...storedExpense, type: 'income' }, TODAY, storedExpense)).toBe(FUTURE_INCOME_MESSAGE);
    });
});

describe('futureDate — rule 5: paying today for a future bill or instalment, and unlinked future rows', () => {
    it('allows paying today for a subscription bill due later', () => {
        const row = {
            type: 'expense',
            date: TODAY,
            amount: 35,
            sourceAccountId: 'checking',
            linkedSubscriptionId: 'sub-1',
            linkedSubscriptionDate: LATER,
        };
        expect(futureBalanceProblem(row, TODAY)).toBeNull();
    });

    it('allows paying today for a BNPL instalment due later', () => {
        const row: FutureBalanceRow = {
            type: 'expense',
            date: TODAY,
            amount: 40,
            linkedDebtId: 'bnpl-1',
            linkedPlanId: 'plan-1',
            linkedInstallmentId: 'inst-1',
            sourceAccountId: 'checking',
        };
        expect(futureBalanceProblem(row, TODAY)).toBeNull();
    });

    it('allows a future date on a row that moves no balance', () => {
        expect(futureBalanceProblem({ type: 'expense', date: LATER, amount: 250 }, TODAY)).toBeNull();
        expect(futureBalanceProblem({ type: 'income', date: LATER, amount: 250 }, TODAY)).toBeNull();
    });
});
