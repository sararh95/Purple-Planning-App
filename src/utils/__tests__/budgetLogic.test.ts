import { describe, it, expect } from 'vitest';
import {
    calculateRollover,
    calculate503020,
    validateZeroBased,
    getEnvelopeStatus
} from '../budgetLogic';
import { Transaction } from '../../types';
import { isLegacyMonthCarry } from '../budgetLogic';
import type { Debt, MonthlyClosure } from '../../types';

const tx = (over: Partial<Transaction>): Transaction => ({
    id: Math.random().toString(36).slice(2),
    date: '2026-06-15',
    amount: 0,
    description: 'test',
    category: 'Misc',
    type: 'expense',
    ...over
});

describe('calculateRollover', () => {
    it('separates a legacy carry from income for every income strategy', () => {
        const rows = [tx({ type: 'income', amount: 50 }), tx({ type: 'income', amount: 50, date: '2026-07-01', category: 'Rollover Surplus', description: 'Surplus from June 2026' })];
        expect(rows.filter(row => row.date.startsWith('2026-07') && !isLegacyMonthCarry(row))).toEqual([]);
        expect(calculateRollover(rows, '2026-07')).toBe(50);
    });
    it('uses an explicit closed-month allowance without creating income', () => {
        expect(calculateRollover([tx({ type: 'income', amount: 1000 })], '2026-07', [{ id: '2026-06', carryAmount: -50, effectsVersion: 1 } as any])).toBe(-50);
    });
    it('retains a negative allowance when a legacy deficit row also exists', () => {
        const rows = [tx({ amount: 50 }), tx({ amount: 50, date: '2026-07-01', category: 'Debt', description: 'Deficit from June 2026' })];
        expect(calculateRollover(rows, '2026-07')).toBe(-50);
        expect(isLegacyMonthCarry(rows[1])).toBe(true);
    });
    it('returns previous-month income minus expenses', () => {
        const txs = [
            tx({ type: 'income', amount: 3000, date: '2026-06-01' }),
            tx({ type: 'expense', amount: 1200, date: '2026-06-10' }),
            tx({ type: 'expense', amount: 300, date: '2026-06-30' }),
            // Current-month noise must be ignored
            tx({ type: 'income', amount: 9999, date: '2026-07-01' })
        ];
        expect(calculateRollover(txs, '2026-07')).toBe(1500);
    });

    it('crosses the year boundary (January looks at December)', () => {
        const txs = [
            tx({ type: 'income', amount: 500, date: '2025-12-20' }),
            tx({ type: 'expense', amount: 100, date: '2025-12-25' })
        ];
        expect(calculateRollover(txs, '2026-01')).toBe(400);
    });

    it('excludes Emergency Dip income from rollover', () => {
        const txs = [
            tx({ type: 'income', amount: 1000, date: '2026-06-01' }),
            tx({ type: 'income', amount: 250, date: '2026-06-02', category: 'Emergency Dip' })
        ];
        expect(calculateRollover(txs, '2026-07')).toBe(1000);
    });

    it('returns a negative rollover for a deficit month', () => {
        const txs = [
            tx({ type: 'income', amount: 100, date: '2026-06-01' }),
            tx({ type: 'expense', amount: 400, date: '2026-06-02' })
        ];
        expect(calculateRollover(txs, '2026-07')).toBe(-300);
    });
});

describe('G6 rollover spending', () => {
    const card: Debt = { id: 'card', name: 'Test Card', type: 'credit_card', balance: 100, rate: 0, minPayment: 0 };
    const loan: Debt = { ...card, id: 'loan', name: 'Test Loan', type: 'loan' };
    // This call signature also runs on BASE, where the fourth argument is ignored.
    const rollover: (rows: Transaction[], month: string, closures: MonthlyClosure[], debts: Debt[]) => number = calculateRollover;
    const previousMonth = [
        tx({ type: 'income', amount: 1000 }),
        tx({ category: 'Groceries', amount: 100, sourceDebtId: card.id }),
    ];
    const payment = (fields: Partial<Transaction>) => tx({
        category: 'Debt Repayment', description: 'Payment to Test Card', amount: 100,
        linkedDebtId: card.id, ...fields,
    });

    it.each([
        ['full card principal', payment({ principalAmount: 100 }), 900],
        ['card principal with interest', payment({ principalAmount: 90 }), 890],
        ['legacy card payment without principalAmount', payment({}), 900],
        ['payment to a loan', payment({ linkedDebtId: loan.id, principalAmount: 100 }), 800],
        ['payment linked to a missing debt', payment({ linkedDebtId: 'deleted-card', principalAmount: 100 }), 800],
        ['name-only payment', payment({ linkedDebtId: undefined, principalAmount: 100 }), 800],
    ] as const)('calculates fallback for %s', (label, row, expected) => {
        const actual = rollover([...previousMonth, row], '2026-07', [], [card, loan]);
        console.log(`G6 rollover ${label}: got ${actual}, expected ${expected}`);
        expect(actual).toBe(expected);
    });

    it('keeps the saved version 1 carry for a month with a card payment', () => {
        const closure: MonthlyClosure = {
            id: '2026-06', dateClosed: '2026-07-01', isClosed: true, status: 'finalized',
            totalSpend: 200, totalLimit: 100, surplus: -100, selectedAction: 'deduct',
            carryAmount: -100, effectsVersion: 1,
        };
        const actual = rollover([...previousMonth, payment({ principalAmount: 100 })], '2026-07', [closure], [card]);
        console.log(`G6 saved version 1 carry: got ${actual}, expected -100`);
        expect(actual).toBe(-100);
    });
});

describe('calculate503020', () => {
    it('splits a clean income exactly 50/30/20', () => {
        expect(calculate503020(1000)).toEqual({ needs: 500, wants: 300, savings: 200 });
    });

    // BL-O52. The previous version of this test asserted 999 -> 499/299/199,
    // which sums to 997 — it encoded the bug rather than catching it. Flooring
    // all three shares independently always loses the remainder, and
    // validateZeroBased only reports "balanced" within a cent, so pressing the
    // app's own auto-allocate button left a zero-based budget permanently
    // unbalanced with a dollar or two dangling.
    it('always totals exactly the income, never a cent less', () => {
        for (const income of [999, 3001, 3333, 5555.55, 1234.56, 0.99, 7, 100000.01]) {
            const { needs, wants, savings } = calculate503020(income);
            expect(needs + wants + savings).toBeCloseTo(income, 10);
        }
    });

    it('gives the lost remainder to needs, and only the remainder', () => {
        // The three cases proven in the ledger, with their old shortfalls.
        expect(calculate503020(3001)).toEqual({ needs: 1501, wants: 900, savings: 600 });   // was $1 short
        expect(calculate503020(3333)).toEqual({ needs: 1668, wants: 999, savings: 666 });   // was $2 short
        expect(calculate503020(999)).toEqual({ needs: 501, wants: 299, savings: 199 });
    });

    it('keeps wants and savings at or below their true share', () => {
        // Needs absorbs the rounding, so the two discretionary buckets are never
        // inflated past 30% / 20% — the direction that matters for a budget.
        for (const income of [999, 3001, 3333, 5555.55]) {
            const { wants, savings } = calculate503020(income);
            expect(wants).toBeLessThanOrEqual(income * 0.30);
            expect(savings).toBeLessThanOrEqual(income * 0.20);
        }
    });

    it('feeds a budget that validateZeroBased calls balanced', () => {
        // The end-to-end point of the fix: auto-allocate then validate.
        for (const income of [999, 3001, 5555.55]) {
            const d = calculate503020(income);
            expect(validateZeroBased(income, d.needs + d.wants + d.savings).isBalanced).toBe(true);
        }
    });
});

describe('validateZeroBased', () => {
    it('reports balanced within a cent', () => {
        expect(validateZeroBased(1000, 1000).isBalanced).toBe(true);
        expect(validateZeroBased(1000, 1000.005).isBalanced).toBe(true);
    });

    it('reports under-allocation (money left to assign)', () => {
        const r = validateZeroBased(1000, 900);
        expect(r.status).toBe('under');
        expect(r.remaining).toBe(100);
    });

    it('reports over-allocation', () => {
        expect(validateZeroBased(1000, 1100).status).toBe('over');
    });
});

describe('getEnvelopeStatus', () => {
    it('unfunded envelope is empty', () => {
        expect(getEnvelopeStatus(0, 0).status).toBe('empty');
    });

    it('overspending flips to overspent', () => {
        expect(getEnvelopeStatus(100, 101).status).toBe('overspent');
    });

    it('under 20% remaining is low', () => {
        expect(getEnvelopeStatus(100, 81).status).toBe('low');
        expect(getEnvelopeStatus(100, 80).status).toBe('healthy');
    });

    it('percentage caps at 100 even when far overspent', () => {
        expect(getEnvelopeStatus(100, 500).percentage).toBe(100);
    });
});
