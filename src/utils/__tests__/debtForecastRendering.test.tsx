import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import DebtCard from '../../components/DebtCard';
import type { Debt } from '../../types';
const debt: Debt = { id: 'forecast', name: 'Test loan', balance: 1000, rate: 0, minPayment: 1 };
const render = (changes: Partial<Debt> = {}) => renderToStaticMarkup(<DebtCard debt={{ ...debt, ...changes }} strategy="avalanche" showPayoffPlan />);
describe('truthful debt forecasts', () => {
    it('labels card overpayment as credit with no negative interest or utilization', () => {
        const html = render({ type: 'credit_card', balance: -50, rate: 24, creditLimit: 1000 });
        expect(html).toContain('$50 credit');
        expect(html).toContain('$0.00/mo interest');
        expect(html).toContain('0% Utilized');
        expect(html).not.toContain('width:-');
    });
    it('does not label a capped forecast with an unpaid balance as debt free', () => {
        const html = render();
        expect(html).not.toContain('Debt Free by');
        expect(html).toContain('Balance remains after 360 months');
        expect(html).toContain('$640.00');
    });
    it('still shows a debt-free date when the forecast actually pays off the balance', () => {
        expect(render({ minPayment: 100 })).toContain('Debt Free by');
    });
    it('explains that zero-interest debt requires a positive payment without inventing growing interest', () => {
        const html = render({ minPayment: 0 });
        expect(html).toContain('Choose a positive monthly payment');
        expect(html).not.toContain('balance grows faster');
    });
    it('does not claim the balance grows when a payment exactly covers interest', () => {
        const html = render({ rate: 12, minPayment: 10 });
        expect(html).toContain('does not reduce the balance');
        expect(html).not.toContain('balance grows faster');
    });
});
