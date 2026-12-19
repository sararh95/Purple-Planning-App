import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CompactCalendar from '../../components/CompactCalendar';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import type { BNPLPlan, Debt, Subscription, Transaction } from '../../types';
import { isDebtPayment } from '../paymentStatus';
import { subscriptionPaymentStatus } from '../subscriptionMatching';

const september = new Date(2026, 8, 15, 12);
const card: Debt = { id: 'card', name: 'Juniper Card', type: 'credit_card', rate: 0, balance: 500, minPayment: 50, dueDate: 20 };
const weekly: Debt = { ...card, id: 'loan', name: 'Cedar Loan', type: 'loan', frequency: 'weekly', startDate: '2026-09-01' };
const otherCard: Debt = { ...card, id: 'other-card', name: 'Maple Card' };
const provider: Debt = { ...card, id: 'provider', name: 'Birch Pay', type: 'bnpl' };
const subscription: Subscription = {
    id: 'subscription', name: 'Elm Video', category: 'Streaming', cost: 50, renewalDate: '2026-09-12',
    renewalType: 'Manual', frequency: 'Monthly', usage: 'Medium', logoText: '', logoColor: '', logoBg: '',
};
const plan: BNPLPlan = {
    id: 'plan', debtId: provider.id, merchant: 'Desk', startDate: '2026-09-18',
    frequency: 'monthly', status: 'active', totalAmount: 50, remainingBalance: 50,
    installments: [{ id: 'installment', amount: 50, dueDate: '2026-09-18', status: 'pending' }],
};

const expense = (fields: Partial<Transaction> = {}): Transaction => ({
    id: 'actual', date: '2026-09-12', description: 'Saved payment', amount: 50, type: 'expense',
    category: 'Debt', linkedDebtId: card.id, ...fields,
});

type CalendarInputs = Parameters<typeof useCalendarEvents>[0];
type Events = ReturnType<typeof useCalendarEvents>['eventsByDay'];
function calendar(inputs: Partial<CalendarInputs> = {}) {
    let events: Events = new Map();
    function Probe() {
        events = useCalendarEvents({
            debts: [card], currentDate: september, transactions: [], subscriptions: [], budgets: [], bnplPlans: [], ...inputs,
        }).eventsByDay;
        return null;
    }
    renderToStaticMarkup(<Probe />);
    return events;
}

const rows = (events: Events) => [...events.values()].flat();
const savedRows = (events: Events, id: string) => rows(events).filter(row => row.id === id);
function expectActual(events: Events, payment: Transaction) {
    expect(savedRows(events, payment.id), `one saved row for ${payment.id}`).toEqual([
        expect.objectContaining({
            id: payment.id, date: payment.date, description: payment.description, amount: payment.amount, isPaid: true,
        }),
    ]);
    expect(events.get(Number(payment.date.slice(-2)))?.map(row => row.id)).toContain(payment.id);
}

function expectAbsentInAdjacentMonths(inputs: Partial<CalendarInputs>, ...payments: Transaction[]) {
    for (const month of [7, 9]) {
        const events = calendar({ ...inputs, currentDate: new Date(2026, month, 15, 12) });
        for (const payment of payments) expect(savedRows(events, payment.id)).toHaveLength(0);
    }
}

const due = (events: Events, day: number, debt = card) =>
    events.get(day)?.find(row => row.description === `${debt.name} Payment`);

function dayMarkup(events: Events, day: number) {
    const selectedDate = new Date(2026, 8, day, 12);
    const html = renderToStaticMarkup(<CompactCalendar
        eventsByDay={new Map([[day, events.get(day) ?? []]])} currentDate={september} selectedDate={selectedDate}
    />);
    const [grid, selected = ''] = html.split(`Selected Day Details — September ${day}, 2026`);
    const [indicators, hover = ''] = grid.split('group-hover:opacity-100');
    return { selected, hover, indicators };
}

function rowMarkup(panel: string, description: string) {
    const row = panel.split(/<div class="flex justify-between items-center gap-2 [^"]*">/)
        .find((part, index) => index > 0 && part.includes(`>${description}</span>`));
    expect(row, `visible row for ${description}`).toBeDefined();
    return row ?? '';
}

const rowAmount = (row: string) => row.match(/<span class="text-xs font-bold shrink-0 [^"]*">([^<]+)<\/span>/)?.[1];

function expectPaidDueDisplay(panel: string, description: string, paidDay: number) {
    const row = rowMarkup(panel, description);
    expect(row).toContain('>Paid</span>');
    const date = new Date(2026, 8, paidDay, 12).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    expect(row).toContain(`>on ${date}</span>`);
    expect(rowAmount(row), 'a paid ordinary due has no row amount').toBeUndefined();
}

function dailyNet(events: Events, day: number) {
    if (!events.get(day)?.length) {
        expect(dayMarkup(events, day).hover).toBe('');
        return '$0.00';
    }
    const panel = dayMarkup(events, day).hover;
    const net = panel.match(/Daily Net<\/span><span[^>]*>([^<]+)<\/span>/)?.[1];
    expect(net, `Daily Net rendered for September ${day}`).toBeDefined();
    return net!;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(september);
});
afterEach(() => vi.useRealTimers());

describe('Calendar ordinary debt payment regression', () => {
    it.each([12, 20])('R1 shows the full overpayment on September %s with its saved ID', day => {
        const payment = expense({ amount: 150, principalAmount: 100, date: `2026-09-${day}` });
        const inputs = { transactions: [payment] };
        const events = calendar(inputs);
        expectActual(events, payment);
        expectAbsentInAdjacentMonths(inputs, payment);
        const { selected, hover, indicators } = dayMarkup(events, day);
        for (const panel of [selected, hover]) {
            expect(rowAmount(rowMarkup(panel, payment.description))).toBe('-$150');
            expect(panel.match(/text-xs font-bold shrink-0/g)).toHaveLength(1);
        }
        expect(dailyNet(events, day)).toBe('-$150.00');
        expect(indicators).toContain('size-1 rounded-full bg-orange-500');
        if (day === 20) expect(indicators).toContain('h-0.5 w-2 rounded-full bg-emerald-500');
    });

    it.each([12, 20])('R1 keeps a status-only due paid on September %s in both day views', day => {
        const payment = expense({ amount: 150, principalAmount: 100, date: `2026-09-${day}` });
        const events = calendar({ transactions: [payment] });
        expect(due(events, 20)).toMatchObject({ date: '2026-09-20', isPaid: true, paidOnDate: payment.date });
        const { selected, hover } = dayMarkup(events, 20);
        for (const panel of [selected, hover]) expectPaidDueDisplay(panel, 'Juniper Card Payment', day);
        expect(dailyNet(events, 20)).toBe(day === 20 ? '-$150.00' : '$0.00');
    });

    it.each([
        ['no due day', { dueDate: undefined }],
        ['first weekly due in October', { frequency: 'weekly' as const, startDate: '2026-10-01' }],
        ['no minimum or target', { minPayment: 0 }],
    ] as const)('R2 shows a payment even with %s', (_label, schedule) => {
        const debt: Debt = { ...card, type: 'loan', ...schedule };
        const payment = expense({ amount: 35 });
        const inputs = { debts: [debt], transactions: [payment] };
        const events = calendar(inputs);
        expectActual(events, payment);
        expect(rows(events)).toHaveLength(1);
        expectAbsentInAdjacentMonths(inputs, payment);
    });

    it.each([[30, 45], [37.50, 37.50]])('R3 keeps both same-day payments, $%s and $%s, at full value', (first, second) => {
        const payments = [first, second].map((amount, index) => expense({
            id: `weekly-payment-${index}`, amount, linkedDebtId: weekly.id, date: '2026-09-02',
        }));
        const inputs = { debts: [weekly], transactions: payments };
        const events = calendar(inputs);
        for (const payment of payments) expectActual(events, payment);
        expect(events.get(2)).toHaveLength(2);
        expectAbsentInAdjacentMonths(inputs, ...payments);
        expect(due(events, 1, weekly)).toMatchObject({ date: '2026-09-01', isPaid: true, paidOnDate: '2026-09-02' });
        expectPaidDueDisplay(dayMarkup(events, 1).selected, 'Cedar Loan Payment', 2);
        expect(due(events, 8, weekly)).toMatchObject({ date: '2026-09-08', isPaid: false, amount: 25 });
        expect(rowAmount(rowMarkup(dayMarkup(events, 8).selected, 'Cedar Loan Payment'))).toBe('-$25');
        for (const day of [15, 22, 29]) expect(due(events, day, weekly)).toMatchObject({ date: `2026-09-${day}`, isPaid: false, amount: 50 });
    });

    it('R5a honors the card link when the description names a subscription too', () => {
        const payment = expense({ description: 'Juniper Card and Elm Video' });
        const events = calendar({ subscriptions: [subscription], transactions: [payment] });
        expectActual(events, payment);
        expect(rows(events)).toHaveLength(3);
        expect(due(events, 20)).toMatchObject({ isPaid: true, paidOnDate: payment.date });
        expect(savedRows(events, 'sub-subscription-12')).toEqual([expect.objectContaining({ isPaid: false, amount: 50 })]);
    });

    it.each([
        ['assigned by name', {}, 12],
        ['explicit subscription ID', { linkedSubscriptionId: subscription.id }, 12],
        ['explicit occurrence date', { linkedSubscriptionDate: '2026-09-12' }, 12],
        ['assigned to an off-date occurrence', {}, 14],
    ] as const)('R5b credits only the subscription when %s', (_label, links, day) => {
        const payment = expense({ description: 'Juniper Card and Elm Video', linkedDebtId: undefined, ...links });
        const sub = { ...subscription, renewalDate: `2026-09-${day}` };
        expect(subscriptionPaymentStatus(sub, [payment], 2026, 8, [sub])[0]?.payments.map(row => row.id)).toEqual([payment.id]);
        const events = calendar({ subscriptions: [sub], transactions: [payment] });
        expect(savedRows(events, payment.id)).toHaveLength(0);
        expect(rows(events)).toHaveLength(2);
        expect(savedRows(events, `sub-subscription-${day}`)).toEqual([
            expect.objectContaining({ date: sub.renewalDate, isPaid: true, amount: 50, paidOnDate: payment.date }),
        ]);
        expect(due(events, 20)).toMatchObject({ isPaid: false, amount: 50 });
        if (day === 14) {
            expect(dailyNet(events, 12)).toBe('$0.00');
            expect(dailyNet(events, 14)).toBe('-$50.00');
            expect([12, 14].reduce((total, date) => total + Number(dailyNet(events, date).replace('$', '')), 0)).toBe(-50);
        }
    });

    it.each([
        { label: 'explicit link and zero card balance', balance: 0, cost: 80, linked: true },
        { label: 'explicit link and an open card due', balance: 500, cost: 80, linked: true },
        { label: 'legacy subscription match and an open card due', balance: 500, cost: 55, linked: false },
    ])('R5b keeps an off-date partial subscription payment with $label', ({ balance, cost, linked }) => {
        const debt = { ...card, balance };
        const sub = { ...subscription, cost, renewalDate: '2026-09-14' };
        const payment = expense({
            amount: 50, description: 'Juniper Card and Elm Video', linkedDebtId: undefined,
            ...(linked ? { linkedSubscriptionId: sub.id, linkedSubscriptionDate: sub.renewalDate } : {}),
        });
        const remainder = cost - payment.amount;
        expect(isDebtPayment(debt, payment)).toBe(true);
        expect(subscriptionPaymentStatus(sub, [payment], 2026, 8, [sub])[0]).toMatchObject({
            projectedDate: sub.renewalDate, isPaid: false, paidAmount: 50, remaining: remainder, payments: [payment],
        });

        const events = calendar({ debts: [debt], subscriptions: [sub], transactions: [payment] });
        expectActual(events, payment);
        expect(savedRows(events, payment.id)[0].eventType).toBe('transaction');
        expect(events.get(12)).toHaveLength(1);
        expect(events.get(14)).toEqual([expect.objectContaining({
            id: 'sub-subscription-14', date: sub.renewalDate, isPaid: false, amount: remainder,
        })]);
        expect(rows(events)).toHaveLength(balance === 0 ? 2 : 3);
        expect(dailyNet(events, 12)).toBe('-$50.00');
        expect(dailyNet(events, 14)).toBe(`-$${remainder}.00`);
        if (balance === 0) expect(due(events, 20, debt)).toBeUndefined();
        else {
            expect(due(events, 20, debt)).toMatchObject({ isPaid: false, amount: 50, paidOnDate: undefined });
            expect(dailyNet(events, 20)).toBe('-$50.00');
        }
    });

    it('R5b still recognizes the ordinary payment when the subscription matcher rejects it', () => {
        const payment = expense({ description: 'Juniper Card and Elm Video', linkedDebtId: undefined });
        const sub = { ...subscription, cost: 65 };
        expect(subscriptionPaymentStatus(sub, [payment], 2026, 8, [sub])[0]?.payments).toHaveLength(0);
        const events = calendar({ subscriptions: [sub], transactions: [payment] });
        expectActual(events, payment);
        expect(rows(events)).toHaveLength(3);
        expect(due(events, 20)).toMatchObject({ isPaid: true, paidOnDate: payment.date });
        expect(savedRows(events, 'sub-subscription-12')).toEqual([expect.objectContaining({ isPaid: false, amount: 65 })]);
    });

    it('R5c shows an ordinary actual when the provider match is only a name guess', () => {
        const payment = expense({ linkedDebtId: undefined, amount: 55, description: 'Juniper Card and Birch Pay' });
        expect(isDebtPayment(card, payment)).toBe(true);
        expect(isDebtPayment(provider, payment)).toBe(true);
        const events = calendar({ debts: [card, provider], bnplPlans: [plan], transactions: [payment] });
        expectActual(events, payment);
        expect(rows(events)).toHaveLength(3);
        expect(due(events, 20)).toMatchObject({ isPaid: true, paidOnDate: payment.date });
        expect(savedRows(events, 'bnpl/provider/plan/installment')).toEqual([
            expect.objectContaining({ date: '2026-09-18', amount: 50, isPaid: false }),
        ]);
    });

    it.each([true, false])('R5c keeps a confirmed installment payment in its existing path (links: %s)', linked => {
        const payment = expense({
            linkedDebtId: linked ? provider.id : undefined, linkedPlanId: linked ? plan.id : undefined,
            linkedInstallmentId: linked ? 'installment' : undefined, description: 'Juniper Card and Birch Pay',
        });
        const completed: BNPLPlan = { ...plan, status: 'completed', remainingBalance: 0, installments: [
            { ...plan.installments[0], status: 'paid', paidDate: payment.date, transactionIds: linked ? undefined : [payment.id] },
        ] };
        const events = calendar({ debts: [card, provider], bnplPlans: [completed], transactions: [payment] });
        expect(savedRows(events, payment.id)).toHaveLength(0);
        expect(rows(events)).toHaveLength(2);
        expect(due(events, 20)).toMatchObject({ isPaid: false, amount: 50 });
        expect(savedRows(events, 'bnpl/provider/plan/installment')).toEqual([
            expect.objectContaining({ date: '2026-09-18', amount: 50, isPaid: true }),
        ]);
    });

    it('R5d shows an ambiguous saved payment once and leaves both ordinary dues unpaid', () => {
        const payment = expense({ linkedDebtId: undefined, amount: 55, description: 'Juniper Card and Maple Card' });
        expect(isDebtPayment(card, payment)).toBe(true);
        expect(isDebtPayment(otherCard, payment)).toBe(true);
        const events = calendar({ debts: [card, otherCard], transactions: [payment] });
        for (const debt of [card, otherCard]) expect(due(events, 20, debt)).toMatchObject({ isPaid: false, amount: 50 });
        expectActual(events, payment);
        expect(rows(events)).toHaveLength(3);
        expect(dailyNet(events, 12)).toBe('-$55.00');
        expect(dailyNet(events, 20)).toBe('-$100.00');
    });

    it.each([false, true])('R6 keeps an exact payment and credits only its destination (card-funded: %s)', cardFunded => {
        const payment = expense({ sourceDebtId: cardFunded ? otherCard.id : undefined, description: 'Juniper Card and Maple Card' });
        const inputs = { debts: cardFunded ? [card, otherCard] : [card], transactions: [payment] };
        const events = calendar(inputs);
        expectActual(events, payment);
        expectAbsentInAdjacentMonths(inputs, payment);
        expect(due(events, 20)).toMatchObject({ isPaid: true, paidOnDate: payment.date });
        expectPaidDueDisplay(dayMarkup(events, 20).selected, 'Juniper Card Payment', 12);
        if (cardFunded) expect(due(events, 20, otherCard)).toMatchObject({ isPaid: false, amount: 50 });
    });

    it.each([[8, 20.10, '-$20.1', '-$20.10'], [9, 39.80, '-$39.8', '-$39.80']] as const)(
        'R7 shows the unpaid remainder for clock month index %s', (month, amount, display, net) => {
            vi.setSystemTime(new Date(2026, month, 15, 12));
            const payment = expense({ amount: 10.20 });
            const inputs = { debts: [{ ...card, balance: 20.10 }], transactions: [payment] };
            const events = calendar(inputs);
            expect(due(events, 20)).toMatchObject({ isPaid: false, amount });
            const { selected, hover } = dayMarkup(events, 20);
            for (const panel of [selected, hover]) expect(rowAmount(rowMarkup(panel, 'Juniper Card Payment'))).toBe(display);
            expect(dailyNet(events, 20)).toBe(net);
            expectActual(events, payment);
            expectAbsentInAdjacentMonths(inputs, payment);
            expect(dailyNet(events, 12)).toBe('-$10.20');
        },
    );

    it('R8 keeps recurring actual amounts and other paid rows in both day views', () => {
        const date = '2026-09-20';
        const payment = expense({ amount: 75, date, isRecurring: true });
        const sub = { ...subscription, cost: 15, renewalDate: date };
        const subPayment = expense({
            id: 'streaming', description: sub.name, amount: 15, date, linkedDebtId: undefined,
            linkedSubscriptionId: sub.id, linkedSubscriptionDate: date,
        });
        const recurring = expense({
            id: 'other', description: 'Laundry', amount: 12, date, linkedDebtId: undefined, isRecurring: true,
        });
        const completed: BNPLPlan = { ...plan, status: 'completed', remainingBalance: 0, installments: [
            { ...plan.installments[0], amount: 25, dueDate: date, status: 'paid' },
        ] };
        const inputs = { debts: [card, provider], transactions: [payment, subPayment, recurring], subscriptions: [sub], bnplPlans: [completed] };
        const events = calendar(inputs);
        expectActual(events, payment);
        expectAbsentInAdjacentMonths(inputs, payment);
        const { selected, hover, indicators } = dayMarkup(events, 20);
        for (const panel of [selected, hover]) {
            for (const [description, amount] of [[payment.description, 75], [sub.name, 15], ['Desk (Birch Pay)', 25], [recurring.description, 12]]) {
                const row = rowMarkup(panel, String(description));
                expect(row).toContain('>Paid</span>');
                expect(rowAmount(row)).toBe(`-$${amount}`);
            }
            expectPaidDueDisplay(panel, 'Juniper Card Payment', 20);
        }
        expect(indicators).toContain('size-1 rounded-full bg-orange-500');
        expect(dailyNet(events, 20)).toBe('-$127.00');
    });
});

describe('Calendar ordinary debt guards', () => {
    it.each([[500, 8, 50], [20, 8, 20], [20, 9, 50]])(
        'G1 preserves a payment-free due at balance $%s and clock month index %s', (balance, month, amount) => {
            vi.setSystemTime(new Date(2026, month, 15, 12));
            const events = calendar({ debts: [{ ...card, balance }] });
            expect(due(events, 20)).toMatchObject({ date: '2026-09-20', isPaid: false, amount });
            expect(rowAmount(rowMarkup(dayMarkup(events, 20).selected, 'Juniper Card Payment'))).toBe(`-$${amount}`);
            expect(dailyNet(events, 20)).toBe(`-$${amount}.00`);
        },
    );

    it('G2 preserves linked income and a card charge without crediting either toward the due', () => {
        const income = expense({ id: 'loan-income', description: 'Loan disbursement', type: 'income', date: '2026-09-10', amount: 200 });
        const charge = expense({ id: 'charge', description: 'Juniper Card purchase', linkedDebtId: undefined, sourceDebtId: card.id });
        const events = calendar({ transactions: [income, charge] });
        expectActual(events, income);
        expectActual(events, charge);
        expect(due(events, 20)).toMatchObject({ isPaid: false, amount: 50 });
    });

    it.each(['2026-09-12', '2026-08-12'])('G2 preserves month-scoped due credit for an old unlinked expense on %s', date => {
        const payment = expense({ date, amount: 55, description: 'Juniper Card legacy payment', linkedDebtId: undefined });
        const events = calendar({ transactions: [payment] });
        if (date.startsWith('2026-09')) expect(due(events, 20)).toMatchObject({ isPaid: true, paidOnDate: date });
        else expect(due(events, 20)).toMatchObject({ isPaid: false, amount: 50 });
    });

    it.each([0, -20])('G3 preserves the full payment and no due at balance $%s', balance => {
        const payment = expense({ amount: 74 });
        const inputs = { debts: [{ ...card, balance }], transactions: [payment] };
        const events = calendar(inputs);
        expectActual(events, payment);
        expect(rows(events)).toHaveLength(1);
        expectAbsentInAdjacentMonths(inputs, payment);
        expect(rows(calendar({ ...inputs, currentDate: new Date(2026, 9, 15, 12) }))).toHaveLength(0);
    });

    it('G3 preserves the amount and Daily Net of a paid budget', () => {
        const events = calendar({ debts: [], budgets: [{ category: 'Fuel', spent: 40, limit: 40, dueDate: 20 }] });
        expect(savedRows(events, 'budget-Fuel')).toEqual([expect.objectContaining({ amount: 40, isPaid: true, date: '2026-09-20' })]);
        expect(rowAmount(rowMarkup(dayMarkup(events, 20).selected, 'Fuel Budget'))).toBe('-$40');
        expect(dailyNet(events, 20)).toBe('-$40.00');
    });
});
