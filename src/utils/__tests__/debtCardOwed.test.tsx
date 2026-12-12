import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DebtCard from '../../components/DebtCard';
import type { Debt, Transaction } from '../../types';
import { debtSchedule } from '../debtSchedule';

const card = (fields: Partial<Debt> = {}): Debt => ({ id: 'store', name: 'Store Card', type: 'credit_card',
    balance: 20, minPayment: 25, rate: 26.99, dueDate: 20, ...fields });
const render = (debt: Debt, selectedMonth = new Date(2026, 10, 1), recentTransactions: Transaction[] = []) =>
    renderToStaticMarkup(<DebtCard debt={debt} strategy="avalanche" selectedMonth={selectedMonth}
        recentTransactions={recentTransactions} onMakePayment={() => undefined} showPayoffPlan />);
// Read the face's /mo line specifically: the balance elsewhere already showed the right number.
const face = (html: string) => html.match(/<span[^>]*text-2xl[^>]*>\$([^<]+)<\/span><span[^>]*>\/mo<\/span>/)?.[1];

describe('H17 BL-O191: the unpaid DebtCard face agrees with Pay Now', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 5, 12)); });
    afterEach(() => vi.useRealTimers());
    it('shows $20 on the payment face for a $25 minimum when only $20 is owed', () => {
        expect(face(render(card()))).toBe('20');
    });
    it('shows $220 on the payment face for a $300 target when only $220 is owed', () => {
        const html = render(card({ balance: 220, targetPayment: 300 }));
        expect(face(html)).toBe('220');
        expect(html).toContain('Includes +$195 extra');
    });
    it('shows $120 left after a $100 payment without subtracting it twice', () => {
        const html = render(card({ balance: 120, targetPayment: 300 }), new Date(2026, 10, 1), [{
            id: 'pay', date: '2026-11-04', type: 'expense', amount: 100, principalAmount: 100,
            category: 'Store Card', description: 'Payment for Store Card', linkedDebtId: 'store', sourceAccountId: 'checking',
        }]);
        expect(html).toMatch(/\$120<\/span><span[^>]*>left/);
        expect(html).toContain('$100 of $220 paid'); expect(html).toContain('Pay Rest');
    });
    it('keeps the selected past month plan and disables payment', () => {
        const html = render(card({ balance: 20, targetPayment: 300 }), new Date(2026, 9, 1));
        expect(face(html)).toBe('300'); expect(html).toContain('Cannot pay in past months');
    });
    it('also caps the face on Debt Manager, which supplies no recentTransactions or month', () => {
        const html = renderToStaticMarkup(<DebtCard debt={card()} strategy="avalanche" showPayoffPlan />);
        expect(face(html)).toBe('20');
    });
    it('keeps forecasts and interest warnings based on the scheduled plan', () => {
        const debt = card({ balance: 220, minPayment: 25, targetPayment: 300 });
        expect(debtSchedule(debt, '2026-11').map(row => row.amount)).toEqual([300]);
        expect(render(debt)).toContain('Debt Free by');
        // Deliberately high synthetic APR: the capped ask of $20 equals interest,
        // but the recurring $25 plan reduces it. Feeding the ask to the forecast
        // would incorrectly replace its payoff date with a non-reduction warning.
        const capped = render(card({ balance: 20, minPayment: 25, rate: 1200 }));
        expect(face(capped)).toBe('20');
        expect(capped).toContain('Debt Free by');
        expect(capped).not.toContain('This payment does not reduce the balance');
        const impossible = render(card({ balance: 1000, rate: 12, minPayment: 10 }));
        expect(impossible).toContain('This payment does not reduce the balance');
        expect(impossible).not.toContain('Debt Free by');
    });
});
