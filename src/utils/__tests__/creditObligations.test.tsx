import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { paymentStatusFor } from '../paymentStatus';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import type { Debt, Transaction } from '../../types';

// These cases exercise a credit balance in the current month, not past history.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 8, 15, 12)); });
afterEach(() => { vi.useRealTimers(); });

const debt: Debt = { id: 'card', name: 'Credit card', type: 'credit_card', balance: -50, minPayment: 500, rate: 25, dueDate: 25 };
const payment: Transaction = { id: 'payment', linkedDebtId: 'card', type: 'expense', category: 'Debt', amount: 74, date: '2026-09-14', description: 'Card payment' };
it('keeps paid history without requesting another payment on a credit balance', () => {
    expect(paymentStatusFor(debt, [payment], '2026-09')).toMatchObject({ state: 'paid', paid: 74, expected: 74, remaining: 0 });
});
it('retains actual paid obligations without projecting a future bill on a card in credit', () => {
    let result: ReturnType<typeof useCalendarEvents>;
    function Probe() { result = useCalendarEvents({ transactions: [payment], debts: [debt], subscriptions: [], budgets: [], bnplPlans: [], currentDate: new Date(2026, 8, 1) }); return null; }
    renderToStaticMarkup(<Probe />);
    expect(result!.eventsByDay.get(25) || []).toHaveLength(0);
    expect(result!.eventsByDay.get(14)?.find(row => row.id === 'payment')).toMatchObject({ amount: 74, isPaid: true });
    expect(result!.monthlyStats.breakdown.find(row => row.id === 'debt-card')).toMatchObject({ amount: 74, paidAmount: 74, isPaid: true });
});
