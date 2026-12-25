import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Guards BL-O46 — the AI chat had never seen any of the user's financial data.
 *
 * The client called `chat({ message, contextType })`, sending the context LABEL
 * ('full_audit', 'goals', …) in the payload. The server reads `contextData`, so
 * it was always undefined and the prompt's `USER'S FINANCIAL DATA (for context):`
 * section rendered the literal string `{}`. The headline "AI Financial Analyst"
 * answered every question as a generic chatbot.
 *
 * The important test here is the LAST one: it asserts the wire payload actually
 * carries data. That is the assertion that fails against the old client.
 */

const callable = vi.fn();

vi.mock('firebase/functions', () => ({
    httpsCallable: () => callable
}));
vi.mock('../../../config/firebase', () => ({ functions: {} }));

// AI is switched OFF in the real config (see src/config/features.ts). These
// tests are about the wire contract, not the switch, so they pin it ON —
// otherwise the BL-O46 regression guard would silently stop testing anything
// the moment AI was paused. The switch itself is tested at the bottom.
vi.mock('../../../config/features', () => ({
    AI_ENABLED: true,
    AI_DISABLED_MESSAGE: 'AI is off'
}));

import { buildChatContext, sendChatMessage, ChatFinanceData } from '../cloudAIService';

/** Minimal but realistic finance state; only the fields the builder reads. */
const financeData = (): ChatFinanceData => ({
    transactions: [
        { id: 't1', date: '2026-01-05', amount: 12, description: 'Coffee', category: 'Dining', type: 'expense' },
        { id: 't2', date: '2026-03-02', amount: 40, description: 'Petrol', category: 'Transport', type: 'expense' },
        { id: 't3', date: '2026-02-11', amount: 900, description: 'Salary', category: 'Income', type: 'income' }
    ] as any,
    budgets: [{ id: 'b1', category: 'Dining', limit: 200, spent: 12 }] as any,
    goals: [{ id: 'g1', name: 'Vacation', targetAmount: 3000, savedAmount: 500 }] as any,
    subscriptions: [{ id: 's1', name: 'Streamly', cost: 12 }] as any,
    debts: [{ id: 'd1', name: 'Visa', balance: -1500, rate: 19 }] as any,
    spendingDebts: [],
    accounts: [{ id: 'a1', name: 'Checking', type: 'checking', balance: 2200 }] as any,
    sinkingFunds: [{ id: 'f1', name: 'Car repair', savedAmount: 150 }] as any
});

describe('buildChatContext', () => {
    it('H3 gives AI spending and card principal separately without changing recorded amounts', () => {
        const data = financeData();
        data.debts = [{ id: 'card', type: 'credit_card', name: 'Mock Card', balance: 100, rate: 0, minPayment: 30 }];
        data.spendingDebts = data.debts;
        data.transactions = [
            { id: 'dinner', date: '2026-11-04', type: 'expense', category: 'Food', description: 'Dinner', amount: 30, sourceDebtId: 'card' },
            { id: 'payment', date: '2026-11-04', type: 'expense', category: 'Debt Repayment', description: 'Payment', amount: 30, principalAmount: 25, linkedDebtId: 'card' },
        ];
        for (const mode of ['general', 'full_audit', 'transactions', 'budget'] as const) {
            const ctx = buildChatContext(mode, data) as any;
            expect(ctx.spendingSummary).toEqual({ spending: 35, debtPayments: 25 });
            if (ctx.recentTransactions) {
                const payment = ctx.recentTransactions.find((t: any) => t.id === 'payment');
                expect(payment.amount).toBe(30);
                expect(payment.spendingAmount).toBe(5);
                expect(payment.debtPaymentPrincipal).toBe(25);
            }
        }
        // BL-O449: the card is deleted. The sums stay, and no debt is made up.
        data.debts = []; data.spendingDebts = [{ id: 'card', type: 'credit_card' }];
        const after = buildChatContext('general', data) as any;
        expect(after.spendingSummary).toEqual({ spending: 35, debtPayments: 25 });
        expect(after.summary.totalDebt).toBe(0);
        expect(data.transactions[1].amount).toBe(30);
        expect(data.transactions[1]).not.toHaveProperty('spendingAmount');
    });
    it('full_audit carries the real rows, not an empty object', () => {
        const ctx = buildChatContext('full_audit', financeData()) as any;
        expect(Object.keys(ctx).length).toBeGreaterThan(0);
        expect(ctx.recentTransactions).toHaveLength(3);
        expect(ctx.budgets).toHaveLength(1);
        expect(ctx.goals).toHaveLength(1);
        expect(ctx.debts).toHaveLength(1);
    });

    it('orders transactions newest first', () => {
        const ctx = buildChatContext('transactions', financeData()) as any;
        expect(ctx.recentTransactions.map((t: any) => t.date)).toEqual([
            '2026-03-02',
            '2026-02-11',
            '2026-01-05'
        ]);
    });

    it('caps transactions so the prompt cannot grow without bound', () => {
        const many = financeData();
        many.transactions = Array.from({ length: 120 }, (_, i) => ({
            id: `t${i}`,
            date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
            amount: i,
            description: 'x',
            category: 'Dining',
            type: 'expense'
        })) as any;
        const ctx = buildChatContext('full_audit', many) as any;
        expect(ctx.recentTransactions).toHaveLength(50);
    });

    it('goals context carries goals and sinking funds', () => {
        const ctx = buildChatContext('goals', financeData()) as any;
        expect(ctx.goals).toHaveLength(1);
        expect(ctx.sinkingFunds).toHaveLength(1);
    });

    it('general is a summary, not a dump of every row', () => {
        const ctx = buildChatContext('general', financeData()) as any;
        expect(ctx.summary.totalDebt).toBe(1500);
        expect(ctx.summary.transactionCount).toBe(3);
        expect(ctx.recentTransactions).toBeUndefined();
    });

    it('an empty account produces a summary rather than throwing', () => {
        const empty: ChatFinanceData = {
            transactions: [], budgets: [], goals: [],
            subscriptions: [], debts: [], spendingDebts: [], accounts: [], sinkingFunds: []
        };
        expect(() => buildChatContext('full_audit', empty)).not.toThrow();
        expect((buildChatContext('general', empty) as any).summary.totalDebt).toBe(0);
    });
});

describe('sendChatMessage — the wire payload', () => {
    beforeEach(() => {
        callable.mockReset();
        callable.mockResolvedValue({ data: { reply: 'ok' } });
    });

    it('sends the financial data in contextData, which is the field the server reads', async () => {
        const ctx = buildChatContext('full_audit', financeData());
        await sendChatMessage('How am I doing?', 'full_audit', ctx);

        const sent = callable.mock.calls[0][0];

        // The regression: the old client sent only { message, contextType }, so
        // the server's `contextData` was undefined and the prompt rendered `{}`.
        expect(sent).toHaveProperty('contextData');
        expect(sent.contextData).not.toEqual({});
        expect((sent.contextData as any).debts).toHaveLength(1);
        expect(sent.message).toBe('How am I doing?');
        expect(sent.contextType).toBe('full_audit');
    });
});

/**
 * Guards the Gemini kill switch (src/config/features.ts + functions/src/genai.ts).
 *
 * The point of the switch is that NO request leaves for Google. A test that only
 * checked the thrown message would still pass if the call went out first, so the
 * load-bearing assertion in each case below is `callable` was never invoked.
 */
describe('the Gemini kill switch', () => {
    const loadWithAIOff = async () => {
        vi.resetModules();
        vi.doMock('firebase/functions', () => ({ httpsCallable: () => callable }));
        vi.doMock('../../../config/firebase', () => ({ functions: {} }));
        vi.doMock('../../../config/features', () => ({
            AI_ENABLED: false,
            AI_DISABLED_MESSAGE: 'AI is off'
        }));
        callable.mockReset();
        callable.mockResolvedValue({ data: { reply: 'should never happen' } });
        return import('../cloudAIService');
    };

    it('blocks the chat call and says why', async () => {
        const svc = await loadWithAIOff();
        await expect(svc.sendChatMessage('How am I doing?')).rejects.toThrow('AI is off');
        expect(callable).not.toHaveBeenCalled();
    });

    it('blocks the insights call', async () => {
        const svc = await loadWithAIOff();
        await expect(svc.fetchFinancialInsights([], [], [])).rejects.toThrow('AI is off');
        expect(callable).not.toHaveBeenCalled();
    });

    it('degrades categorisation to local heuristics instead of failing', async () => {
        const svc = await loadWithAIOff();
        const out = await svc.suggestCategories([
            { id: 'x1', date: '2026-08-01', amount: 9, description: 'STARBUCKS', category: '', type: 'expense' }
        ] as any);

        // No cloud call, but the user still gets a categorisation.
        expect(callable).not.toHaveBeenCalled();
        expect(Array.isArray(out)).toBe(true);
    });
});
