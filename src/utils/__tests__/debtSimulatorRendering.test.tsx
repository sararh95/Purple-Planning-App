import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import DebtSimulator from '../../components/planning/DebtSimulator';

const finance = vi.hoisted(() => ({
    debts: [{ id: 'slow', name: 'Synthetic slow loan', balance: 1000, rate: 0, minPayment: 1 }],
    projectedSafeToSpend: 0, allBNPLPlans: [],
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));

describe('capped simulator explanation', () => {
    it('filters credits before choosing the two hybrid quick wins', () => {
        const previous = finance.debts;
        finance.debts = [
            { id: 'credit', name: 'Credit marker', balance: -50, rate: 0, minPayment: 0 },
            { id: 'a', name: 'Alpha marker', balance: 100, rate: 1, minPayment: 10 },
            { id: 'b', name: 'Bravo marker', balance: 200, rate: 2, minPayment: 10 },
            { id: 'c', name: 'Charlie marker', balance: 1000, rate: 30, minPayment: 10 },
        ];
        try {
            const html = renderToStaticMarkup(<DebtSimulator initialPlan={{ strategy: 'hybrid', extraPayment: 0, oneTimePayment: 0 }} />);
            expect(html.indexOf('Alpha marker')).toBeLessThan(html.indexOf('Bravo marker'));
            expect(html.indexOf('Bravo marker')).toBeLessThan(html.indexOf('Charlie marker'));
            expect(html).not.toContain('Credit marker');
        } finally { finance.debts = previous; }
    });
    it('reports the forecast limit without claiming interest grows on a zero-interest loan', () => {
        const html = renderToStaticMarkup(<DebtSimulator initialPlan={{ strategy: 'avalanche', extraPayment: 0, oneTimePayment: 0 }} />);
        expect(html).toContain('Beyond forecast limit');
        expect(html).toContain('Savings unavailable');
        expect(html).not.toContain('>Never<');
        expect(html).not.toContain('interest grows faster');
        expect(html).toContain('Simplified monthly-interest estimate');
    });
});
