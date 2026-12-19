import { describe, expect, it, vi } from 'vitest';
import type { Budget, IncomeSource, Transaction } from '../../../types';
import { analyzeBudgetHealth, type BudgetInsight } from '../cloudAIService';

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));
vi.mock('../../../config/firebase', () => ({ functions: {} }));

// The BASE function ignores the fourth argument. Exercise the same call before and after the fix.
const analyze: (
    budgets: Budget[], transactions: Transaction[], lookback: number, sources: IncomeSource[],
) => Promise<BudgetInsight[]> = analyzeBudgetHealth;

const reimbursement: IncomeSource = {
    id: 'reimbursement', name: 'Work repayment', type: 'reimbursement',
    frequency: 'one-time', expectedMonthly: 0, receivedThisMonth: 0,
};

function transaction(overrides: Partial<Transaction>): Transaction {
    return {
        id: 'expense', date: '2026-11-10', amount: 400, category: 'Food',
        type: 'expense', description: 'Groceries', ...overrides,
    };
}

function income(overrides: Partial<Transaction> = {}) {
    return transaction({ id: 'income', type: 'income', amount: 100, description: 'Refund', ...overrides });
}

async function check(
    limit: number,
    type: Budget['type'],
    transactions: Transaction[],
    expected: Omit<BudgetInsight, 'categoryId'>,
    category = 'Food',
) {
    expect(await analyze([{ category, limit, spent: 0, type }], transactions, 3, [reimbursement]))
        .toEqual([{ categoryId: category, ...expected }]);
}

const overBudget = (amount: number, percent: number, variance: number, suggestedLimit = amount) => ({
    status: 'over_budget' as const, variance, suggestedLimit,
    reason: `You spent ${amount} this month (${percent}% of limit).`,
});

const underBudget = (variance: number, suggestedLimit: number) => ({
    status: 'under_budget' as const, variance, suggestedLimit,
    reason: 'You consistently spend less than budgeted. Free up cash?',
});

const onTrack = (variance: number, suggestedLimit: number) => ({
    status: 'on_track' as const, variance, suggestedLimit, reason: 'On track.',
});

describe('Budget Prep net spending', () => {
    it('R4a subtracts a card credit identified only by its saved card link', async () => {
        await check(250, 'want', [transaction({}), income({ sourceDebtId: 'card' })],
            overBudget(300, 120, 50));
    });

    it('R4a subtracts a plan refund identified only by its flag', async () => {
        await check(250, 'want', [transaction({ category: 'Debt' }), income({ category: 'Debt', isPlanRefund: true })],
            overBudget(300, 120, 50), 'Debt');
    });

    it('R4b keeps negative net spending and variance and floors the recommendation at zero', async () => {
        await check(250, 'want', [transaction({ amount: 40 }), income({ sourceId: reimbursement.id })],
            underBudget(-310, 0));
    });

    it.each([
        { name: 'no saved source link', fields: {} },
        { name: 'a deleted source link', fields: { sourceId: 'deleted-source' } },
    ])('R4c ignores old income with $name even when its description says Refund', async ({ fields }) => {
        await check(250, 'want', [transaction({}), income(fields)], overBudget(400, 160, 150));
    });

    it('R4d includes an expense charged to a card', async () => {
        await check(250, 'want', [transaction({ sourceDebtId: 'card' })], overBudget(400, 160, 150));
    });

    it('R4e subtracts a plan refund with card evidence only once', async () => {
        await check(250, 'want', [
            transaction({ category: 'Debt' }),
            income({ category: 'Debt', isPlanRefund: true, sourceDebtId: 'card' }),
        ], overBudget(300, 120, 50), 'Debt');
    });

    it.each([0, 100])('R4f ignores a flagged plan refund transfer of $%i', async (amount) => {
        await check(250, 'want', [
            transaction({ category: 'Debt' }),
            transaction({
                id: 'plan-refund', category: 'Debt', type: 'transfer', amount,
                isPlanRefund: true, linkedDebtId: 'debt', linkedPlanId: 'plan',
            }),
        ], overBudget(400, 160, 150), 'Debt');
    });

    it('R4g excludes an old Month End deficit bookkeeping row', async () => {
        await check(250, 'want', [
            transaction({ category: 'Debt' }),
            transaction({ id: 'carry', category: 'Debt', amount: 100, description: 'Deficit from prior month' }),
        ], overBudget(400, 160, 150), 'Debt');
    });
});

describe('Budget Prep cent boundaries', () => {
    it.each([
        { spent: 11.21, expected: onTrack(1.01, 10.20) },
        { spent: 11.22, expected: onTrack(1.02, 10.20) },
        { spent: 11.23, expected: overBudget(11.23, 110, 1.03, 20) },
    ])('R8 checks $spent against a 10.20-dollar limit', async ({ spent, expected }) => {
        await check(10.20, 'want', [transaction({ amount: spent })], expected);
    });

    it.each([
        { spent: 79.99, type: 'want', expected: underBudget(-20.01, 80) },
        { spent: 80, type: 'want', expected: onTrack(-20, 100) },
        { spent: 80.01, type: 'want', expected: onTrack(-19.99, 100) },
        { spent: 79.99, type: 'need', expected: onTrack(-20.01, 100) },
        { spent: 79.99, type: 'savings', expected: onTrack(-20.01, 100) },
    ] as const)('R8 checks $spent against a 100-dollar $type limit', async ({ spent, type, expected }) => {
        await check(100, type, [transaction({ amount: spent })], expected);
    });

    it('R8 offers a rounded increase from zero and explains the zero limit', async () => {
        await check(0, 'want', [transaction({ amount: 12.34 })], {
            status: 'over_budget', variance: 12.34, suggestedLimit: 20,
            reason: 'You spent 12.34 this month (limit is $0.00).',
        });
    });

    it('R8 keeps a zero limit when there is no spending', async () => {
        await check(0, 'want', [], onTrack(0, 0));
    });
});
