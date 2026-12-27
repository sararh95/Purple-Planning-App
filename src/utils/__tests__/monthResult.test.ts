import type { Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    actionFitsResult,
    calculateMonthResult,
    calculateRollover,
    isLegacyMonthCarry,
    previousMonthId,
    reconcileDraftClosure,
} from '../budgetLogic';
import { dashboardBudgets } from '../dashboardData';
import { debtsForSpending, type SpendingDebt } from '../spendingTotals';
import { finalizeMonthCommand, saveMonthDraftCommand } from '../../services/monthClosure';
import type { Budget, MonthlyClosure, Transaction } from '../../types';

const uid = 'month-result-user';
const db = {} as Firestore;

const { documents, txMock } = vi.hoisted(() => {
    const documents = new Map<string, object>();
    return {
        documents,
        txMock: {
            get: vi.fn(async (path: string) => {
                const data = documents.get(path);
                return { exists: () => data !== undefined, data: () => data };
            }),
            set: vi.fn(),
            update: vi.fn(),
        },
    };
});

vi.mock('firebase/firestore', () => ({
    doc: (_db: Firestore, ...path: string[]) => path.join('/'),
    runTransaction: (_db: Firestore, run: (transaction: typeof txMock) => Promise<void>) => run(txMock),
}));

const makeTx = (over: Partial<Transaction>): Transaction => ({
    id: over.id ?? Math.random().toString(36).slice(2),
    date: '2026-01-15',
    amount: 0,
    description: 'Row',
    category: 'General',
    type: 'expense',
    ...over,
});

const makeClosure = (over: Partial<MonthlyClosure>): MonthlyClosure => ({
    id: '2026-01',
    isClosed: true,
    status: 'finalized',
    dateClosed: '2026-02-01T00:00:00.000Z',
    totalSpend: 0,
    totalLimit: 0,
    surplus: 0,
    selectedAction: 'rollover',
    effectsVersion: 1,
    carryAmount: 0,
    ...over,
});

describe('calculateMonthResult and calculateRollover (G11)', () => {
    it('computes income less spending in cents for the 3,000 / 2,500 / 500 case and matches calculateRollover', () => {
        const rows = [
            makeTx({ id: 'inc', type: 'income', amount: 3000, category: 'Salary', date: '2026-01-05' }),
            makeTx({ id: 'exp', type: 'expense', amount: 2500, category: 'Living', date: '2026-01-12' }),
        ];
        // Budget limits of 500 never enter the surplus calculation.
        const result = calculateMonthResult(rows, '2026-01');
        expect(result).toEqual({
            incomeCents: 300000,
            spendingCents: 250000,
            netCents: 50000,
            carryInCents: 0,
            leftToCarryCents: 50000,
        });
        expect(calculateRollover(rows, '2026-02')).toBe(500);
    });

    it('excludes Emergency Dip income, transfers, and old carry rows from income and spending', () => {
        const rows = [
            makeTx({ id: 'pay', type: 'income', amount: 3000, category: 'Salary', date: '2026-01-05' }),
            makeTx({ id: 'dip', type: 'income', amount: 400, category: 'Emergency Dip', description: 'Emergency Dip (Loan from Future)', date: '2026-01-06' }),
            makeTx({ id: 'old-surplus', type: 'income', amount: 250, category: 'Rollover Surplus', description: 'Surplus from December 2025', date: '2026-01-01' }),
            makeTx({ id: 'old-deficit', type: 'expense', amount: 180, category: 'Debt', description: 'Deficit from December 2025', date: '2026-01-01' }),
            makeTx({ id: 'xfer', type: 'transfer', amount: 900, category: 'Transfer', date: '2026-01-10' }),
            makeTx({ id: 'exp', type: 'expense', amount: 2500, category: 'Groceries', date: '2026-01-15' }),
        ];
        expect(isLegacyMonthCarry(rows[2])).toBe(true);
        expect(isLegacyMonthCarry(rows[3])).toBe(true);

        const result = calculateMonthResult(rows, '2026-01');
        expect(result).toEqual({
            incomeCents: 300000,
            spendingCents: 250000,
            netCents: 50000,
            carryInCents: 0,
            leftToCarryCents: 50000,
        });
        expect(calculateRollover(rows, '2026-02')).toBe(500);
    });

    it('counts credit card payment interest and fees as spending while excluding card principal', () => {
        const card: SpendingDebt = { id: 'card-1', type: 'credit_card' };
        const rows = [
            makeTx({ id: 'pay', type: 'income', amount: 2000, category: 'Salary', date: '2026-01-05' }),
            makeTx({ id: 'charge', type: 'expense', amount: 600, category: 'Groceries', sourceDebtId: 'card-1', date: '2026-01-10' }),
            makeTx({ id: 'cc-pay', type: 'expense', amount: 625.50, principalAmount: 600, category: 'Debt', linkedDebtId: 'card-1', date: '2026-01-20' }),
        ];

        const result = calculateMonthResult(rows, '2026-01', [], [card]);
        expect(result).toEqual({
            incomeCents: 200000,
            spendingCents: 62550,
            netCents: 137450,
            carryInCents: 0,
            leftToCarryCents: 137450,
        });
        expect(calculateRollover(rows, '2026-02', [], [card])).toBe(1374.5);
    });

    it('excludes card principal for a deleted card via spendingDebts', () => {
        const deletedCard: SpendingDebt = { id: 'gone-card', type: 'credit_card' };
        const spendingDebts = debtsForSpending([], [deletedCard]);
        const rows = [
            makeTx({ id: 'pay', type: 'income', amount: 1000, category: 'Salary', date: '2026-01-05' }),
            makeTx({ id: 'charge', type: 'expense', amount: 400, category: 'Supplies', sourceDebtId: 'gone-card', date: '2026-01-08' }),
            makeTx({ id: 'cc-pay', type: 'expense', amount: 415, principalAmount: 400, category: 'Debt', linkedDebtId: 'gone-card', date: '2026-01-25' }),
        ];

        const result = calculateMonthResult(rows, '2026-01', [], spendingDebts);
        expect(result.spendingCents).toBe(41500);
        expect(result.leftToCarryCents).toBe(58500);
        expect(calculateRollover(rows, '2026-02', [], spendingDebts)).toBe(585);
    });

    it('counts a refund or reimbursement once (raises income, does not also lower spending) without changing budget.spent', () => {
        const rows = [
            makeTx({ id: 'pay', type: 'income', amount: 3000, category: 'Salary', date: '2026-01-05' }),
            makeTx({ id: 'shop', type: 'expense', amount: 500, category: 'Groceries', date: '2026-01-10' }),
            makeTx({ id: 'refund', type: 'income', amount: 100, category: 'Groceries', sourceId: 'reimb-1', date: '2026-01-12' }),
        ];
        const budgets: Budget[] = [
            { id: 'groceries_2026-01', category: 'Groceries', limit: 600, spent: 0, month: '2026-01', type: 'need' },
        ];

        const result = calculateMonthResult(rows, '2026-01');
        // 3,000 + 100 = 3,100 income; 500 spending; 2,600 net (not 2,700 double-counted).
        expect(result.incomeCents).toBe(310000);
        expect(result.spendingCents).toBe(50000);
        expect(result.netCents).toBe(260000);
        expect(calculateRollover(rows, '2026-02')).toBe(2600);

        // budget.spent on the Budget page still nets refunds in the category.
        const pageBudgets = dashboardBudgets(budgets, rows, '2026-01', '2026-01');
        expect(pageBudgets[0].spent).toBe(400);
    });

    it('chains saved v1 carry across Jan (+500) -> Feb (+300) -> Mar (-100) in both calculateMonthResult and calculateRollover', () => {
        const rows = [
            makeTx({ id: 'jan-in', type: 'income', amount: 3000, date: '2026-01-05' }),
            makeTx({ id: 'jan-out', type: 'expense', amount: 2500, date: '2026-01-15' }),
            makeTx({ id: 'feb-in', type: 'income', amount: 3000, date: '2026-02-05' }),
            makeTx({ id: 'feb-out', type: 'expense', amount: 3200, date: '2026-02-15' }),
            makeTx({ id: 'mar-in', type: 'income', amount: 3000, date: '2026-03-05' }),
            makeTx({ id: 'mar-out', type: 'expense', amount: 3400, date: '2026-03-15' }),
        ];

        const jan = calculateMonthResult(rows, '2026-01', []);
        expect(jan.leftToCarryCents).toBe(50000);

        const janClosed = makeClosure({ id: '2026-01', surplus: 500, carryAmount: 500, selectedAction: 'rollover' });
        const feb = calculateMonthResult(rows, '2026-02', [janClosed]);
        expect(feb).toEqual({
            incomeCents: 300000,
            spendingCents: 320000,
            netCents: -20000,
            carryInCents: 50000,
            leftToCarryCents: 30000,
        });
        // Unclosed Feb still agrees on Budget for Mar via calculateRollover.
        expect(calculateRollover(rows, '2026-03', [janClosed])).toBe(300);

        const febClosed = makeClosure({ id: '2026-02', surplus: 300, carryAmount: 300, selectedAction: 'rollover' });
        const mar = calculateMonthResult(rows, '2026-03', [janClosed, febClosed]);
        expect(mar).toEqual({
            incomeCents: 300000,
            spendingCents: 340000,
            netCents: -40000,
            carryInCents: 30000,
            leftToCarryCents: -10000,
        });
        expect(calculateRollover(rows, '2026-04', [janClosed, febClosed])).toBe(-100);
    });

    it('adds a negative saved carry in the same way and retains a reopened month saved carry', () => {
        const rows = [
            makeTx({ id: 'feb-in', type: 'income', amount: 3000, date: '2026-02-05' }),
            makeTx({ id: 'feb-out', type: 'expense', amount: 2600, date: '2026-02-15' }),
        ];
        // Reopened Jan retains effectsVersion 1 and carryAmount -150 while in draft status.
        const janReopened = makeClosure({
            id: '2026-01',
            isClosed: false,
            status: 'draft',
            surplus: -150,
            carryAmount: -150,
            selectedAction: 'deduct',
            effectsVersion: 1,
        });

        const feb = calculateMonthResult(rows, '2026-02', [janReopened]);
        expect(feb.netCents).toBe(40000);
        expect(feb.carryInCents).toBe(-15000);
        expect(feb.leftToCarryCents).toBe(25000);
        expect(calculateRollover(rows, '2026-03', [janReopened])).toBe(250);
    });

    it('adds 0 when the previous month has no v1 saved carry and does not chain further back', () => {
        const rows = [
            makeTx({ id: 'jan-in', type: 'income', amount: 3000, date: '2026-01-05' }),
            makeTx({ id: 'jan-out', type: 'expense', amount: 2500, date: '2026-01-15' }),
            makeTx({ id: 'feb-in', type: 'income', amount: 3000, date: '2026-02-05' }),
            makeTx({ id: 'feb-out', type: 'expense', amount: 3200, date: '2026-02-15' }),
        ];
        // Legacy closure without effectsVersion: 1 does not count as saved v1 carry.
        const legacyJan = makeClosure({ id: '2026-01', effectsVersion: undefined, carryAmount: 500 });

        expect(calculateMonthResult(rows, '2026-02', []).carryInCents).toBe(0);
        expect(calculateMonthResult(rows, '2026-02', []).leftToCarryCents).toBe(-20000);
        expect(calculateMonthResult(rows, '2026-02', [legacyJan]).carryInCents).toBe(0);
        expect(calculateRollover(rows, '2026-03', [])).toBe(-200);
    });

    it('keeps a closed month saved carryAmount in calculateRollover instead of recalculating', () => {
        const rows = [
            makeTx({ id: 'jan-in', type: 'income', amount: 3000, date: '2026-01-05' }),
            makeTx({ id: 'jan-out', type: 'expense', amount: 2500, date: '2026-01-15' }),
        ];
        const closedJan = makeClosure({ id: '2026-01', surplus: 120, carryAmount: 120, effectsVersion: 1 });
        expect(calculateRollover(rows, '2026-02', [closedJan])).toBe(120);
    });

    it('handles no income with spending above 0 without guessing from limits', () => {
        const rows = [
            makeTx({ id: 'rent', type: 'expense', amount: 1450.25, category: 'Housing', date: '2026-04-01' }),
        ];
        const result = calculateMonthResult(rows, '2026-04');
        expect(result).toEqual({
            incomeCents: 0,
            spendingCents: 145025,
            netCents: -145025,
            carryInCents: 0,
            leftToCarryCents: -145025,
        });
        expect(calculateRollover(rows, '2026-05')).toBe(-1450.25);
    });

    it('preserves exact cents without floating-point drift or -0', () => {
        const rows = [
            makeTx({ id: 'i1', type: 'income', amount: 0.1, date: '2026-05-01' }),
            makeTx({ id: 'i2', type: 'income', amount: 0.2, date: '2026-05-02' }),
            makeTx({ id: 'e1', type: 'expense', amount: 0.3, date: '2026-05-03' }),
        ];
        const zeroResult = calculateMonthResult(rows, '2026-05');
        expect(Object.is(zeroResult.netCents, 0)).toBe(true);
        expect(Object.is(zeroResult.leftToCarryCents, 0)).toBe(true);
        expect(Object.is(calculateRollover(rows, '2026-06'), 0)).toBe(true);

        const oddRows = [
            makeTx({ id: 'i3', type: 'income', amount: 1234.56, date: '2026-05-04' }),
            makeTx({ id: 'e2', type: 'expense', amount: 987.65, date: '2026-05-05' }),
        ];
        expect(calculateMonthResult(oddRows, '2026-05').leftToCarryCents).toBe(24691);
        expect(calculateRollover(oddRows, '2026-06')).toBe(246.91);
    });

    it('crosses December to January cleanly', () => {
        expect(previousMonthId('2026-01')).toBe('2025-12');
        const decClosed = makeClosure({ id: '2025-12', surplus: 225.4, carryAmount: 225.4, effectsVersion: 1 });
        const rows = [
            makeTx({ id: 'jan-in', type: 'income', amount: 1000, date: '2026-01-02' }),
            makeTx({ id: 'jan-out', type: 'expense', amount: 1100.15, date: '2026-01-18' }),
        ];

        const jan = calculateMonthResult(rows, '2026-01', [decClosed]);
        expect(jan.carryInCents).toBe(22540);
        expect(jan.netCents).toBe(-10015);
        expect(jan.leftToCarryCents).toBe(12525);
        expect(calculateRollover(rows, '2026-01', [decClosed])).toBe(225.4);
        expect(calculateRollover(rows, '2026-02', [decClosed])).toBe(125.25);
    });
});

describe('reconcileDraftClosure and actionFitsResult (Rule 9)', () => {
    it.each([
        ['rollover', -1, false],
        ['sinking_fund', -50, false],
        ['debt', -0.01, false],
        ['deduct', -1, true],
        ['savings', -50, true],
        ['deduct', 100, false],
        ['savings', 100, false],
        ['deduct', 0, false],
        ['savings', 0, false],
        ['rollover', 0, true],
        ['rollover', 100, true],
        ['sinking_fund', 100, true],
        ['debt', 100, true],
    ] as const)('actionFitsResult(%s, %s) is %s', (action, result, expected) => {
        expect(actionFitsResult(action, result)).toBe(expected);
    });

    it('clears a wrong-sign draft action and its targetGoalId', () => {
        expect(reconcileDraftClosure(
            { selectedAction: 'sinking_fund', targetGoalId: 'goal-1', adjustedSurplus: undefined, surplusBasis: 'cashflow' },
            -200,
        )).toEqual({
            action: null,
            targetGoalId: null,
            adjustedSurplus: null,
            adjustmentCleared: false,
        });

        expect(reconcileDraftClosure(
            { selectedAction: 'deduct', targetGoalId: undefined, adjustedSurplus: undefined, surplusBasis: 'cashflow' },
            500,
        )).toEqual({
            action: null,
            targetGoalId: null,
            adjustedSurplus: null,
            adjustmentCleared: false,
        });
    });

    it('treats a new draft without an action as not chosen, and leaves an old one open', () => {
        expect(reconcileDraftClosure({ surplusBasis: 'cashflow' }, 300).action).toBeNull();
        expect(reconcileDraftClosure({}, 300).action).toBeUndefined();
    });

    it('keeps a manual adjustment only when surplusBasis is cashflow and clears old-basis adjustments with notice', () => {
        expect(reconcileDraftClosure(
            { selectedAction: 'rollover', targetGoalId: undefined, adjustedSurplus: 150, surplusBasis: undefined },
            -200,
        )).toEqual({
            action: null,
            targetGoalId: null,
            adjustedSurplus: null,
            adjustmentCleared: true,
        });

        expect(reconcileDraftClosure(
            { selectedAction: 'deduct', targetGoalId: undefined, adjustedSurplus: -25, surplusBasis: 'cashflow' },
            300,
        )).toEqual({
            action: 'deduct',
            targetGoalId: null,
            adjustedSurplus: -25,
            adjustmentCleared: false,
        });
    });
});

describe('Emergency Dip and the next month (Rule 11)', () => {
    it('takes nothing from the next month until the dip is spent', () => {
        const rows = [
            makeTx({ id: 'jan-in', type: 'income', amount: 3000, category: 'Salary', date: '2026-01-05' }),
            makeTx({ id: 'jan-out', type: 'expense', amount: 2500, category: 'Groceries', date: '2026-01-12' }),
        ];
        const dip = makeTx({ id: 'jan-dip', type: 'income', amount: 200, category: 'Emergency Dip', date: '2026-01-01' });
        const spent = makeTx({ id: 'dip-spend', type: 'expense', amount: 200, date: '2026-01-20' });
        expect(calculateRollover([...rows, dip], '2026-02')).toBe(500);
        expect(calculateRollover([...rows, dip, spent], '2026-02')).toBe(300);
    });
});

describe('monthClosure persistence of surplusBasis and totalIncome (Rule 9)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        documents.clear();
    });

    it('saves surplusBasis cashflow and totalIncome with drafts and finalized closures', async () => {
        const draft: MonthlyClosure = {
            id: '2025-11',
            isClosed: false,
            status: 'draft',
            dateClosed: '2025-12-01T00:00:00.000Z',
            totalIncome: 3000,
            totalSpend: 2500,
            totalLimit: 500,
            surplus: 500,
            surplusBasis: 'cashflow',
            selectedAction: 'rollover',
        };
        await expect(saveMonthDraftCommand(db, uid, draft)).resolves.toBeUndefined();
        expect(txMock.set).toHaveBeenCalledWith(
            `users/${uid}/monthlyClosures/2025-11`,
            expect.objectContaining({ totalIncome: 3000, surplusBasis: 'cashflow', status: 'draft' }),
        );

        vi.clearAllMocks();
        await expect(finalizeMonthCommand(db, uid, { ...draft, isClosed: true, status: 'finalized' }, 'cmd-1')).resolves.toBeUndefined();
        expect(txMock.set).toHaveBeenCalledWith(
            `users/${uid}/monthlyClosures/2025-11`,
            expect.objectContaining({ totalIncome: 3000, surplusBasis: 'cashflow', status: 'finalized', carryAmount: 500 }),
        );
    });

    const feb = (carryIn: number): MonthlyClosure => ({
        id: '2026-02', isClosed: true, status: 'finalized', dateClosed: '2026-03-01T00:00:00.000Z', totalIncome: 3000, carryIn,
        totalSpend: 3200, totalLimit: 500, surplus: carryIn - 200, surplusBasis: 'cashflow', selectedAction: carryIn < 200 ? 'deduct' : 'rollover',
    });
    const january = (carryAmount: number) => documents.set(`users/${uid}/monthlyClosures/2026-01`,
        makeClosure({ id: '2026-01', surplus: carryAmount, carryAmount, selectedAction: 'rollover', effectsVersion: 1 }));

    it('refuses a close when the month before now carries another amount', async () => {
        january(100);
        await expect(finalizeMonthCommand(db, uid, feb(500), 'cmd-3')).rejects.toThrow('The month before changed in another window.');
        expect(txMock.set).not.toHaveBeenCalled();
    });

    it('closes when the month before still carries the amount on the screen, or was never closed', async () => {
        january(500);
        await expect(finalizeMonthCommand(db, uid, feb(500), 'cmd-4')).resolves.toBeUndefined();
        expect(txMock.set).toHaveBeenCalledWith(`users/${uid}/monthlyClosures/2026-02`, expect.objectContaining({ carryIn: 500, carryAmount: 300 }));
        documents.clear();
        await expect(finalizeMonthCommand(db, uid, feb(0), 'cmd-5')).resolves.toBeUndefined();
        expect(txMock.set).toHaveBeenCalledWith(`users/${uid}/monthlyClosures/2026-02`, expect.objectContaining({ carryIn: 0, carryAmount: -200 }));
    });

    it('saves a draft without an action when none is chosen, and refuses to close it', async () => {
        const open = { ...feb(0), isClosed: false, status: 'draft' as const, selectedAction: undefined };
        await expect(saveMonthDraftCommand(db, uid, open)).resolves.toBeUndefined();
        expect(txMock.set.mock.calls[0][1]).not.toHaveProperty('selectedAction');
        await expect(finalizeMonthCommand(db, uid, open, 'cmd-6')).rejects.toThrow('Check the month, amount and selected goal.');
    });

    it('rejects non-finite totalIncome or unknown surplusBasis', async () => {
        const badDraft = {
            id: '2025-11',
            isClosed: false,
            status: 'draft' as const,
            dateClosed: '2025-12-01T00:00:00.000Z',
            totalIncome: Number.NaN,
            totalSpend: 100,
            totalLimit: 100,
            surplus: 0,
            surplusBasis: 'cashflow' as const,
            selectedAction: 'rollover' as const,
        };
        await expect(saveMonthDraftCommand(db, uid, badDraft)).rejects.toThrow('Check the month and draft amounts.');
        await expect(finalizeMonthCommand(db, uid, { ...badDraft, totalIncome: 100, surplusBasis: 'budget' as any }, 'cmd-2')).rejects.toThrow(
            'Check the month, amount and selected goal.',
        );
    });
});
