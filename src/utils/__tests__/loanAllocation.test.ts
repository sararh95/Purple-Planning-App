import { describe, expect, it } from 'vitest';
import { loanAllocationPlan } from '../loanAllocation';
import type { Transaction } from '../../types';

const loan = { id: 'loan', balance: 10000 };
const incomeRows = (amounts: number[] = [2500, 2500, 2500, 2500]): Transaction[] => amounts.map((amount, i) => ({
    id: `income-${i}`, linkedDebtId: 'loan', type: 'income', category: 'Student Loan Income',
    amount, date: '2026-11-01', description: 'Synthetic disbursement',
}));
const plan = (debt = loan, previous: Transaction[] = [], end = '2027-02', amount?: number) =>
    loanAllocationPlan(debt, previous, '2026-11', end, amount);

describe('student loan allocation amounts (BL-O203, BL-O204)', () => {
    it('allows a full year but refuses 13 months before scheduling any income (BL-O218)', () => {
        const year = plan(loan, [], '2027-10');
        expect(year.error).toBe('');
        expect(year.amounts).toHaveLength(12);
        const longer = plan(loan, [], '2027-11');
        expect(longer.amounts).toEqual([]);
        expect(longer.error).toBe('Choose a valid period of 1 to 12 months.');
    });

    it('schedules $10,000 once and leaves zero for a second confirmation', () => {
        expect(plan().amounts).toEqual([2500, 2500, 2500, 2500]);
        const second = plan(loan, incomeRows());
        expect(second.remaining).toBe(0);
        expect(second.amounts).toEqual([]);
    });

    it('uses original principal less fee, excluding interest owed', () => {
        const result = loanAllocationPlan({ ...loan, balance: 10100,
            studentLoanDetails: { originalPrincipal: 10000, originationFee: 100 } }, [], '2026-11', '2027-02');
        expect(result.remaining).toBe(9900);
        expect(result.amounts).toEqual([2475, 2475, 2475, 2475]);
    });

    it('falls back to balance less fee when principal is absent', () => {
        const result = loanAllocationPlan({ ...loan, studentLoanDetails: { originationFee: 100 } }, [], '2026-11', '2027-02');
        expect(result.amounts).toEqual([2475, 2475, 2475, 2475]);
    });

    it('allows a $4,000 split and only the $6,000 remainder next', () => {
        const first = plan(loan, [], '2027-02', 4000);
        expect(first.amounts).toEqual([1000, 1000, 1000, 1000]);
        const second = plan(loan, incomeRows([1000, 1000, 1000, 1000]));
        expect(second.remaining).toBe(6000);
        expect(second.amounts).toEqual([1500, 1500, 1500, 1500]);
    });

    it('puts the odd cent on the last row: $10,000 over three months', () => {
        const result = plan(loan, [], '2027-01');
        expect(result.monthlyAmount).toBe(3333.33);
        expect(result.amounts).toEqual([3333.33, 3333.33, 3333.34]);
        expect(result.amounts.reduce((sum, value) => sum + Math.round(value * 100), 0)).toBe(1000000);
    });

    it('counts legacy fractional income in whole cents per row', () => {
        const result = plan(loan, incomeRows([10000 / 3, 10000 / 3, 10000 / 3]));
        expect(result.allocated).toBe(9999.99);
        expect(result.remaining).toBe(0.01);
    });

    it('leaves zero for old over-allocated income without changing the rows', () => {
        const previous = incomeRows([5000, 5000, 5000, 5000]);
        const copy = structuredClone(previous);
        const result = plan(loan, previous);
        expect(result.allocated).toBe(20000);
        expect(result.remaining).toBe(0);
        expect(result.amounts).toEqual([]);
        expect(previous).toEqual(copy);
    });

    it('ignores income for a different loan', () => {
        expect(plan(loan, incomeRows().map(row => ({ ...row, linkedDebtId: 'another' }))).remaining).toBe(10000);
    });

    it('counts the exact final month of a new odd-cent partial allocation', () => {
        const first = plan(loan, [], '2027-01', 4000.01);
        expect(first.amounts).toEqual([1333.33, 1333.33, 1333.35]);
        expect(plan(loan, incomeRows([1333.33, 1333.33, 1333.35])).remaining).toBe(5999.99);
    });

    it('example 1: a $1,000 income row edited to $7,000 exhausts the $10,000 loan', () => {
        const result = plan(loan, incomeRows([7000, 1000, 1000, 1000]), '2027-02', 6000);
        expect(result.allocated).toBe(10000);
        expect(result.remaining).toBe(0);
        expect(result.amounts).toEqual([]);
    });

    it('example 2: deleting all income rows restores $10,000 of room', () => {
        const rows = incomeRows();
        expect(plan(loan, rows).remaining).toBe(0);
        rows.splice(0);
        expect(plan(loan, rows).remaining).toBe(10000);
        expect(plan(loan, rows).amounts).toEqual([2500, 2500, 2500, 2500]);
    });

    it('editing income down makes room for another allocation', () => {
        expect(plan(loan, incomeRows([500, 2500, 2500, 2500])).remaining).toBe(2000);
    });

    it('does not count a loan payment, a transfer, or other linked income such as a refund', () => {
        const row = incomeRows([1000])[0];
        const result = plan(loan, [row, { ...row, id: 'payment', type: 'expense', category: 'Debt' },
            { ...row, id: 'transfer', type: 'transfer' }, { ...row, id: 'refund', category: 'Refund' }]);
        expect(result.allocated).toBe(1000);
        expect(result.remaining).toBe(9000);
    });

    it.each([0, -1, 10000.01, 1.001, NaN, Infinity])('refuses invalid or excessive requested amount %s', amount => {
        expect(plan(loan, [], '2027-02', amount).amounts).toEqual([]);
    });

    it.each(['', '2026-10', '2026-13', '9999-12'])('refuses an invalid, reversed or oversized period ending %s', end => {
        expect(plan(loan, [], end).amounts).toEqual([]);
    });

    it('does not fall back to balance when an explicit principal is zero', () => {
        expect(loanAllocationPlan({ ...loan, studentLoanDetails: { originalPrincipal: 0 } }, [], '2026-11', '2027-02').remaining).toBe(0);
    });

    it('can schedule a one-cent remainder without creating fractional-cent rows', () => {
        expect(plan(loan, [], '2027-01', 0.01).amounts).toEqual([0, 0, 0.01]);
    });
});
