import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import type { BNPLPlan } from '../../types';

it('gives installments on the same date distinct calendar and obligation identities', () => {
    const plan: BNPLPlan = { id: 'plan', debtId: 'provider', merchant: 'Purchase', totalAmount: 200, remainingBalance: 200,
        frequency: 'monthly', startDate: '2026-09-01', status: 'active', installments: ['a', 'b'].map(id => ({ id, amount: 100, dueDate: '2026-09-01', status: 'pending' })) };
    let result: ReturnType<typeof useCalendarEvents>;
    function Probe() {
        result = useCalendarEvents({ transactions: [], subscriptions: [], debts: [], budgets: [], currentDate: new Date(2026, 8, 1), bnplPlans: [plan] });
        return null;
    }
    renderToStaticMarkup(<Probe />);
    const events = result!.eventsByDay.get(1)!;
    expect(events).toHaveLength(2);
    expect(new Set(events.map(event => event.id)).size).toBe(2);
    const obligations = result!.monthlyStats.breakdown;
    expect(new Set(obligations.map(row => row.id)).size).toBe(obligations.length);
});
