import { describe, expect, it } from 'vitest';
import { planDeleteQuestion, providerDeleteQuestion, debtDeleteQuestion, goalDeleteQuestion } from '../deleteQuestion';

/**
 * D1, `BL-O182`: a delete asks first, and says what goes and what stays
 * (DEBT_SPEC A7: "Deleting anything states its blast radius before it
 * happens"). These are the words of that question. The browser half, that
 * the question appears and Cancel keeps everything, is
 * `tests/delete-asks-first.spec.ts`.
 *
 * What goes and what stays is what the delete commands do today:
 * `deleteBNPLPlan` removes the plan document; `deleteDebt` removes a
 * provider's plans, the debt, and its linked account. Neither removes a
 * transaction, so payments and charges stay.
 */

const installments = [
    { id: 'h1', amount: 40, dueDate: '2026-11-01', status: 'paid' as const },
    { id: 'h2', amount: 40, dueDate: '2026-12-01', status: 'pending' as const },
    { id: 'h3', amount: 40, dueDate: '2027-01-01', status: 'pending' as const }
];

describe('D1: the delete question names what goes and what stays', () => {
    it('a plan: its installments and what is still owed go, its payments stay', () => {
        const question = planDeleteQuestion({ merchant: 'QA Headphones', installments, remainingBalance: 80 }, 'QA Klarna', 1);
        expect(question.title).toBe('Delete QA Headphones?');
        expect(question.message).toBe('Delete the QA Headphones plan from QA Klarna? Its 3 installments go with it, including $80.00 still owed. '
            + 'Its 1 payment stays in your history. This cannot be undone.');
        expect(question.confirmText).toBe('Delete plan');
        expect(planDeleteQuestion({ merchant: 'QA Chair', installments: installments.slice(1), remainingBalance: 80 }, 'QA Klarna', 0).message)
            .toBe('Delete the QA Chair plan from QA Klarna? Its 2 installments go with it, including $80.00 still owed. No payment is removed. This cannot be undone.');
        expect(planDeleteQuestion({ merchant: 'QA Lamp', installments, remainingBalance: 80 }, 'QA Afterpay', 2).message).toContain('Its 2 payments stay in your history.');
    });

    it('a provider: it and every plan go, its payments stay', () => {
        const question = providerDeleteQuestion('QA Afterpay', ['QA Boots', 'QA Lamp'], 1, null);
        expect(question.title).toBe('Delete QA Afterpay?');
        expect(question.message).toBe('Delete QA Afterpay and its 2 plans (QA Boots, QA Lamp)? The plans and their installments go with it. '
            + 'Its 1 payment stays in your history. This cannot be undone.');
        expect(question.confirmText).toBe('Delete provider');
        expect(providerDeleteQuestion('QA Zip', [], 0, null).message).toBe('Delete QA Zip? It has no plans. No payment is removed. This cannot be undone.');
        expect(providerDeleteQuestion('QA Zip', ['QA Desk'], 3, null).message).toContain('Delete QA Zip and its 1 plan (QA Desk)?');
    });

    it('a card or loan: it and its linked account go, its transactions stay', () => {
        const card = debtDeleteQuestion({ name: 'QA Visa', balance: 530 }, 1, 'QA Visa account');
        expect(card.title).toBe('Delete QA Visa?');
        expect(card.message).toBe('Delete QA Visa ($530.00 owed)? Its linked account QA Visa account goes too. '
            + 'Its 1 transaction stays in your history. This cannot be undone.');
        expect(card.confirmText).toBe('Delete debt');
        expect(debtDeleteQuestion({ name: 'QA Car Loan', balance: 5000 }, 0, null).message)
            .toBe('Delete QA Car Loan ($5,000.00 owed)? No transaction is removed. This cannot be undone.');
        expect(debtDeleteQuestion({ name: 'QA Amex', balance: -20 }, 4, null).message)
            .toBe('Delete QA Amex ($20.00 credit)? Its 4 transactions stay in your history. This cannot be undone.');
        // A link whose account the browser cannot see is still named as going.
        expect(debtDeleteQuestion({ name: 'QA Loan', balance: 100 }, 0, '').message).toContain('Its linked account goes too.');
    });

    it('a goal: its plan goes, its money is free, no account and no transaction changes', () => {
        const question = goalDeleteQuestion({ name: 'QA Trip', savedAmount: 300 });
        expect(question.title).toBe('Delete QA Trip?');
        expect(question.message).toBe('Delete QA Trip? Its target, date and monthly plan go with it. The $300.00 set aside for it is no longer reserved. '
            + 'No account balance and no transaction changes. This cannot be undone.');
        expect(question.confirmText).toBe('Delete goal');
        expect(goalDeleteQuestion({ name: 'QA Bike', savedAmount: 0 }).message)
            .toBe('Delete QA Bike? Its target, date and monthly plan go with it. No account balance and no transaction changes. This cannot be undone.');
    });

    it('a provider with a linked account says so too', () => {
        expect(providerDeleteQuestion('QA Affirm', ['QA TV'], 0, 'QA Affirm account').message)
            .toBe('Delete QA Affirm and its 1 plan (QA TV)? The plans and their installments go with it. Its linked account QA Affirm account goes too. '
                + 'No payment is removed. This cannot be undone.');
    });
});
