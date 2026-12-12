import { describe, expect, it } from 'vitest';
import { debtSchema } from '../../schemas/finance.schemas';

describe('card credit validation', () => {
    const debt = { id: 'card', name: 'Card', balance: -50, rate: 24, minPayment: 25 };
    it('preserves a credit balance when a card is edited', () => {
        expect(debtSchema.parse({ ...debt, type: 'credit_card' }).balance).toBe(-50);
    });
    it('refuses negative balances for installment debt', () => {
        expect(debtSchema.safeParse({ ...debt, type: 'loan' }).success).toBe(false);
    });
});
