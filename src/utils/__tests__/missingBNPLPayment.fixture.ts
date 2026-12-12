import type { BNPLPlan, Debt } from '../../types';

// Exact BL-O145 / BL-O182 review example: a confirmed empty transactions query
// does not remove the dangling ID from this paid installment.
export const missingPaymentPlan: BNPLPlan = {
    id: 'boots', debtId: 'p', userId: 'u', merchant: 'Boots', status: 'active', frequency: 'monthly',
    startDate: '2026-10-01', totalAmount: 50, remainingBalance: 25,
    installments: [
        { id: 'i1', amount: 25, dueDate: '2026-10-01', status: 'paid', transactionIds: ['deleted-payment'] },
        { id: 'i2', amount: 25, dueDate: '2026-12-01', status: 'pending' },
    ],
};
export const missingPaymentProvider: Debt = { id: 'p', name: 'Provider', type: 'bnpl', balance: 25, minPayment: 0, rate: 0 };
