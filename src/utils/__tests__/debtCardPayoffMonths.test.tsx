import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DebtCard from '../../components/DebtCard';
import type { Debt } from '../../types';
import { averageMonthlyPayment, generatePayoffPlan } from '../payoffUtils';

const debt = (fields: Partial<Debt>): Debt => ({ id: 'd', name: 'Debt', type: 'loan', balance: 1000, minPayment: 25, rate: 0, ...fields }) as Debt;
const months = (value: Debt, year: number, month: number) => renderToStaticMarkup(<DebtCard debt={value} strategy="avalanche"
    selectedMonth={new Date(year, month, 1)} recentTransactions={[]} onMakePayment={() => undefined} showPayoffPlan />).match(/Payoff Plan \((\d+) months\)/)?.[1];
/** Before the first payment, 4 Mondays, 4 Mondays, 5 Mondays. */
const views = [[2026, 10], [2026, 11], [2027, 1], [2027, 2]] as const;

describe('months to pay off do not change with the month on screen (BL-O368)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 20, 12)); });
    afterEach(() => vi.useRealTimers());
    it.each([
        ['weekly: 25 x 52 / 12 = 108.33 a month', { frequency: 'weekly', startDate: '2026-12-07' }, '10'],
        ['every two weeks: 25 x 26 / 12 = 54.17 a month', { frequency: 'bi-weekly', startDate: '2026-12-07' }, '19'],
        ['weekly with a larger monthly target', { frequency: 'weekly', startDate: '2026-12-07', targetPayment: 250 }, '4'],
        ['weekly with a smaller monthly target', { frequency: 'weekly', startDate: '2026-12-07', targetPayment: 50 }, '10'],
        ['monthly', { dueDate: 15 }, '40'],
        ['monthly with a target', { dueDate: 15, targetPayment: 250 }, '4'],
    ] as [string, Partial<Debt>, string][])('%s', (_name, fields, expected) => {
        expect(views.map(([year, month]) => months(debt(fields), year, month))).toEqual(views.map(() => expected));
    });
    it('lists whole-cent payments that add up to the debt', () => {
        expect(averageMonthlyPayment(25, 'weekly')).toBe(108.34);
        expect(averageMonthlyPayment(2.4, 'bi-weekly')).toBe(5.2);
        for (const [frequency, last] of [['weekly', 108.26], ['bi-weekly', 54.09]] as const) {
            const rows = generatePayoffPlan(debt({ balance: 1300 }), averageMonthlyPayment(25, frequency));
            expect(rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0)).toBe(130000);
            expect(rows.at(-1)?.amount).toBe(last);
        }
    });
});
