import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Debt, Transaction } from '../../types';

/**
 * H17 / BL-O191: what Add Expense displays and prefills when a person selects
 * a debt, using its real handlers and the same initial date that Expenses sends.
 *
 * No DOM library is installed (see `addExpensePaidFrom.test.tsx`), and a static
 * render cannot click. So `react`'s hooks are swapped for a small runner below:
 * it calls the component as a function, keeps each hook's value in call order,
 * runs effects after each pass, and passes again until nothing changes. The
 * component, its handlers and every helper it calls are the real code. The
 * coordinator runs tests/owed-screens.spec.ts for browser proof.
 */
const runner = vi.hoisted(() => ({
    slots: [] as { value?: unknown; deps?: unknown[]; ran?: boolean }[],
    index: 0,
    layoutEffects: [] as (() => unknown)[],
    effects: [] as (() => unknown)[],
    dirty: false,
}));
vi.mock('react', async importOriginal => {
    const actual = await importOriginal<typeof import('react')>();
    const changed = (before?: unknown[], after?: unknown[]) => !before || !after || before.length !== after.length || before.some((value, i) => !Object.is(value, after[i]));
    const slot = () => { const i = runner.index++; runner.slots[i] ??= {}; return runner.slots[i]; };
    const useState = (initial: unknown) => {
        const s = slot();
        if (!('value' in s)) s.value = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        const set = (next: unknown) => {
            const value = typeof next === 'function' ? (next as (v: unknown) => unknown)(s.value) : next;
            if (!Object.is(value, s.value)) { s.value = value; runner.dirty = true; }
        };
        return [s.value, set];
    };
    const useRef = (initial: unknown) => { const s = slot(); if (!('value' in s)) s.value = { current: initial }; return s.value; };
    const useMemo = (create: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (!s.ran || changed(s.deps, deps)) { s.value = create(); s.deps = deps; s.ran = true; }
        return s.value;
    };
    const effectHook = (queue: 'layoutEffects' | 'effects') => (effect: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (!s.ran || changed(s.deps, deps)) { s.ran = true; s.deps = deps; runner[queue].push(effect); }
    };
    const hooks = { useState, useRef, useMemo, useEffect: effectHook('effects'), useLayoutEffect: effectHook('layoutEffects') };
    return { ...actual, ...hooks, default: { ...actual, ...hooks } };
});

const finance = vi.hoisted(() => ({
    budgets: [], subscriptions: [] as unknown[], incomeSources: [] as unknown[], allBNPLPlans: [] as unknown[],
    accounts: [] as unknown[], debts: [] as unknown[], transactions: [] as unknown[],
    logIncome: async () => ({ ok: true }), addTransaction: async () => ({ ok: true }), payBNPLInstallment: async () => ({ ok: true }),
    refreshBudgetSpend: () => undefined, isMonthLocked: () => false
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('../../components/modals/Modal', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../../utils/confetti', () => ({ triggerConfetti: () => undefined }));
const toasts = vi.hoisted(() => ({ error: [] as string[] }));
vi.mock('react-hot-toast', () => ({
    default: Object.assign(() => undefined, { error: (message: string) => { toasts.error.push(message); }, success: () => undefined })
}));
import { AddExpenseModal } from '../../components/AddExpenseModal';

type Element = { type: unknown; props: Record<string, any> };
function* walk(node: unknown): Generator<Element> {
    if (Array.isArray(node)) { for (const child of node) yield* walk(child); return; }
    if (!node || typeof node !== 'object' || !('props' in node)) return;
    yield node as Element;
    yield* walk((node as Element).props.children);
}
const text = (node: unknown): string => Array.isArray(node) ? node.map(text).join('')
    : typeof node === 'string' || typeof node === 'number' ? String(node)
    : node && typeof node === 'object' && 'props' in node ? text((node as Element).props.children) : '';

/** Mount the real form, then click, type and submit through its own handlers. */
function mount(props: React.ComponentProps<typeof AddExpenseModal>) {
    runner.slots = [];
    let tree: unknown;
    /** One drawing. Like React, layout effects run with it; the other effects wait. */
    const draw = () => {
        tree = AddExpenseModal(props);
        for (const effect of runner.layoutEffects.splice(0)) effect();
    };
    const settle = () => {
        for (let pass = 0; pass < 50; pass++) {
            runner.index = 0;
            runner.dirty = false;
            draw();
            const effects = runner.effects.splice(0);
            for (const effect of effects) effect();
            if (!runner.dirty) return;
        }
        throw new Error('the form did not settle');
    };
    settle();
    const find = (match: (el: Element) => boolean, what: string) => {
        const found = [...walk(tree)].find(match);
        if (!found) throw new Error(`not on the form: ${what}`);
        return found;
    };
    return {
        refresh: settle,
        /** A data snapshot is drawn, and a key or a tab click lands before React runs the waiting effects of that drawing (BL-O238). */
        whileSnapshotLands(action: { type: string } | { tab: string }) {
            runner.index = 0;
            draw();
            const waiting = runner.effects.splice(0);
            if ('type' in action) find(el => el.type === 'input' && el.props.placeholder === '0.00', 'Amount').props.onChange({ target: { value: action.type } });
            else find(el => el.type === 'button' && !el.props.type && text(el) === action.tab, `${action.tab} tab`).props.onClick();
            for (const effect of waiting) effect();
            settle();
        },
        /** A tab in the tab bar: Expense, Debt, Subscription, Income. */
        clickTab(label: string) { find(el => el.type === 'button' && !el.props.type && text(el) === label, `${label} tab`).props.onClick(); settle(); },
        /** A tile in a picker, by the name printed on it: a debt, or a category. */
        clickTile(name: string) { find(el => el.type === 'button' && el.props.type === 'button' && [...walk(el.props.children)].some(t => ['p', 'span', 'div'].includes(t.type as string) && text(t) === name), `${name} tile`).props.onClick(); settle(); },
        typeDate(value: string) { find(el => el.type === 'input' && el.props.type === 'date', 'Date').props.onChange({ target: { value } }); settle(); },
        typeAmount(value: string) { find(el => el.type === 'input' && el.props.placeholder === '0.00', 'Amount').props.onChange({ target: { value } }); settle(); },
        /** The list of pending installments of a pay later provider. -1 takes the choice away. */
        pickInstallment(index: number) {
            const list = find(el => el.type === 'select' && el.props['aria-label'] === 'BNPL installment', 'BNPL installment');
            const values = [...walk(list.props.children)].filter(el => el.type === 'option' && el.props.value).map(el => el.props.value);
            list.props.onChange({ target: { value: values[index] ?? '' } }); settle();
        },
        amount() { return find(el => el.type === 'input' && el.props.placeholder === '0.00', 'Amount').props; },
        tile(name: string) { return text(find(el => el.type === 'button' && el.props.type === 'button' && [...walk(el.props.children)].some(t => t.type === 'p' && text(t) === name), `${name} tile`)); },
        selectedDebt() { return [...walk(tree)].filter(el => el.type === 'button' && el.props.style?.background).map(text); },
        async submit() { await find(el => el.type === 'form', 'form').props.onSubmit({ preventDefault: () => undefined }); settle(); },
    };
}

const card = (changes: Partial<Debt> = {}): Debt => ({
    id: 'store', name: 'Store Card', type: 'credit_card', balance: 20, minPayment: 25, rate: 26.99, dueDate: 20, ...changes,
});
const payment: Transaction = { id: 'pay', date: '2026-11-04', amount: 100, principalAmount: 100,
    category: 'Store Card', description: 'Payment for Store Card', type: 'expense',
    linkedDebtId: 'store', sourceAccountId: 'checking' };
const open = (date?: string) => mount({ onSave: vi.fn(), onCancel: vi.fn(), allowedTabs: ['general', 'debt', 'subscription'],
    ...(date ? { initialData: { date } } : {}) });
beforeEach(() => {
    toasts.error = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 5, 12));
    finance.debts = [card()]; finance.transactions = []; finance.allBNPLPlans = []; finance.accounts = [];
    finance.subscriptions = []; finance.incomeSources = [];
});
afterEach(() => vi.useRealTimers());

// Literal expectations; these execute handleDebtSelect, not paymentStatusFor in isolation.
describe('H17 BL-O191: Add Expense asks only what is left in the form month', () => {
    it('updates the automatic $20 to $10 after a live $10 principal payment and saves $10', async () => {
        const onSave = vi.fn();
        const form = mount({ onSave, onCancel: vi.fn(), initialData: { date: '2026-11-05' } });
        form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('20');

        finance.debts = [card({ balance: 10 })];
        form.refresh();
        finance.transactions = [{ ...payment, amount: 10, principalAmount: 10 }];
        form.refresh();

        expect(form.tile('Store Card')).toBe('Store Card$10');
        expect(form.amount().value).toBe('10');
        await form.submit();
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ amount: 10, principalAmount: 10, linkedDebtId: 'store' }));
    });
    it('follows a debt-only snapshot when its minimum changes', () => {
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        finance.debts = [card({ minPayment: 5 })];
        form.refresh();
        expect(form.tile('Store Card')).toBe('Store Card$5');
        expect(form.amount().value).toBe('5');
    });
    it.each([false, true])('keeps a %s edited payment or typed amount through live snapshots', async editing => {
        const onSave = vi.fn(); const onUpdate = vi.fn();
        const form = mount({ onSave, onUpdate, onCancel: vi.fn(), ...(editing ? { transaction: payment } : {}) });
        if (!editing) { form.clickTab('Debt'); form.clickTile('Store Card'); form.typeAmount('7.50'); }
        finance.debts = [card({ balance: 10, rate: 12 })];
        finance.transactions = [{ ...payment, id: 'remote', amount: 10, principalAmount: 10 }];
        form.refresh(); form.clickTab('Debt');
        expect(form.amount().value).toBe(editing ? '100' : '7.50');
        await form.submit();
        const expected = expect.objectContaining({ amount: editing ? 100 : 7.5, principalAmount: editing ? 100 : 7.5, linkedDebtId: 'store' });
        if (editing) expect(onUpdate).toHaveBeenCalledWith('pay', expected);
        else expect(onSave).toHaveBeenCalledWith(expected);
    });
    it.each(['Pay Now', 'the Debt tab'])('keeps 100 typed from %s when a snapshot lands with the first key (BL-O238)', async from => {
        finance.debts = [card({ balance: 220, targetPayment: 300 })];
        const onSave = vi.fn();
        const form = mount({ onSave, onCancel: vi.fn(), initialData: from === 'Pay Now' ? { date: '2026-11-05', amount: 220, linkedDebtId: 'store' } : { date: '2026-11-05' } });
        if (from === 'the Debt tab') { form.clickTab('Debt'); form.clickTile('Store Card'); }
        expect(form.amount().value).toBe('220');

        finance.debts = [card({ balance: 220, targetPayment: 300 })];
        finance.transactions = [];
        form.whileSnapshotLands({ type: '100' });

        expect(form.amount().value).toBe('100');
        await form.submit();
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ amount: 100, principalAmount: 100, linkedDebtId: 'store' }));
    });
    it.each(['nothing', '100'])('leaves the amount empty on the Expense tab clicked as a snapshot lands, after %s was typed (BL-O238)', typed => {
        finance.debts = [card({ balance: 220, targetPayment: 300 })];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        if (typed !== 'nothing') form.typeAmount(typed);
        finance.debts = [card({ balance: 220, targetPayment: 300 })];
        finance.transactions = [];
        form.whileSnapshotLands({ tab: 'Expense' });
        expect(form.amount().value).toBe('');
    });
    it('fills the amount again after a typed one is cleared by the Expense tab', () => {
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card'); form.typeAmount('7.50');
        form.clickTab('Expense'); expect(form.amount().value).toBe('');
        form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('20');
    });
    it.each([false, true])('refuses to save a deleted debt for an existing payment: %s', async editing => {
        const onSave = vi.fn(); const onUpdate = vi.fn(); const onCancel = vi.fn();
        const form = mount({ onSave, onUpdate, onCancel, ...(editing ? { transaction: payment } : {}) });
        if (!editing) { form.clickTab('Debt'); form.clickTile('Store Card'); }
        finance.debts = [];
        form.refresh();
        expect(form.selectedDebt()).toEqual([]);
        await form.submit();
        expect(onSave).not.toHaveBeenCalled(); expect(onUpdate).not.toHaveBeenCalled(); expect(onCancel).not.toHaveBeenCalled();
        expect(toasts.error).toContain('The selected debt is no longer available. Choose another debt before saving.');
    });
    it('uses the live debt type for the amount lock and H10 edit refusal', async () => {
        const onUpdate = vi.fn();
        const form = mount({ transaction: payment, onSave: vi.fn(), onUpdate, onCancel: vi.fn() });
        expect(form.amount().readOnly).toBe(false);
        finance.debts = [card({ type: 'bnpl' })];
        form.refresh();
        expect(form.amount().readOnly).toBe(true);
        expect(form.amount().value).toBe('100');
        await form.submit();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(toasts.error.some(message => message.startsWith('A BNPL payment must pay an installment'))).toBe(true);
    });
    it.each([
        ['minimum exceeds balance', { balance: 20 }, [], '20'],
        ['balance includes cents', { balance: 20.49 }, [], '20.49'],
        ['target exceeds balance', { balance: 220, targetPayment: 300 }, [], '220'],
        ['after a $100 payment', { balance: 120, targetPayment: 300 }, [payment], '120'],
    ] as const)('%s: clicking the debt prefills the owed amount', (_name, fields, rows, expected) => {
        finance.debts = [card(fields)]; finance.transactions = [...rows];
        const form = open('2026-11-05'); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe(expected);
        expect(form.amount().readOnly).toBe(false);
    });
    it.each([
        [{ balance: 20 }, [], 'Store Card$20'],
        [{ balance: 20.49 }, [], 'Store Card$20.49'],
        [{ balance: 220, targetPayment: 300 }, [], 'Store Card$220'],
        [{ balance: 120, targetPayment: 300 }, [payment], 'Store Card$120'],
    ] as const)('prints the same remaining amount on the tile (case %#)', (fields, rows, expected) => {
        finance.debts = [card(fields)]; finance.transactions = [...rows];
        const form = open(); form.clickTab('Debt');
        expect(form.tile('Store Card')).toBe(expected);
    });
    it.each([0, -10])('leaves the prefill empty at balance %s and accepts a typed amount', balance => {
        finance.debts = [card({ balance })];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('');
        expect(form.amount().readOnly).toBe(false);
        form.typeAmount('17'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('17');
    });
    it('leaves the prefill empty when this month is paid but a balance remains', () => {
        finance.debts = [card({ balance: 500 })]; finance.transactions = [{ ...payment, amount: 25 }];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('');
    });
    it('keeps a hand-typed amount when a debt is selected', () => {
        const form = open(); form.clickTab('Debt'); form.typeAmount('7.50'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('7.50');
    });
    it('uses the Date field month, retaining a past month plan after changing the date', () => {
        finance.debts = [card({ balance: 20, targetPayment: 300 })];
        const form = open(); form.clickTab('Debt'); form.typeDate('2026-10-05');
        expect(form.tile('Store Card')).toBe('Store Card$300');
        form.clickTile('Store Card'); expect(form.amount().value).toBe('300');
    });
    it('replaces the automatic $300 past-month amount with $20 when Date returns to November', () => {
        finance.debts = [card({ balance: 20, minPayment: 25, targetPayment: 300 })];
        const form = open(); form.clickTab('Debt'); form.typeDate('2026-10-05');
        form.clickTile('Store Card'); expect(form.amount().value).toBe('300');
        form.typeDate('2026-11-05');
        expect(form.tile('Store Card')).toBe('Store Card$20');
        expect(form.amount().value).toBe('20');
        form.clickTile('Store Card'); expect(form.amount().value).toBe('20');
    });
    it('keeps a typed overpayment through a date change and another debt selection', () => {
        finance.debts = [card({ targetPayment: 300 }), card({ id: 'other', name: 'Other Card', balance: 10 })];
        const form = open('2026-10-05'); form.clickTab('Debt'); form.clickTile('Store Card');
        form.typeAmount('350'); form.typeDate('2026-11-05'); form.clickTile('Other Card');
        expect(form.amount().value).toBe('350');
    });
    it('keeps an edited payment amount through date changes and debt selection', () => {
        const form = mount({ transaction: payment, onSave: vi.fn(), onCancel: vi.fn() });
        form.typeDate('2026-10-05'); form.clickTile('Store Card'); form.typeDate('2026-11-05');
        expect(form.amount().value).toBe('100');
    });
    it('replaces an automatic amount for another debt and clears it when nothing is owed', () => {
        finance.debts = [card(), card({ id: 'other', name: 'Other Card', balance: 10 }), card({ id: 'zero', name: 'Paid Card', balance: 0 })];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('20');
        form.clickTile('Other Card'); expect(form.amount().value).toBe('10');
        form.clickTile('Paid Card'); expect(form.amount().value).toBe('');
    });
    it.each([['Pay Now', 20, []], ['Pay Rest', 120, [payment]]] as const)('%s preset follows Date until the person types', (_label, balance, rows) => {
        finance.debts = [card({ balance, targetPayment: 300 })]; finance.transactions = [...rows];
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), initialData: {
            amount: balance, linkedDebtId: 'store', category: 'Store Card', description: 'Payment for Store Card',
        } });
        expect(form.amount().value).toBe(String(balance));
        form.typeDate('2026-10-05'); expect(form.amount().value).toBe('300');
        form.typeDate('2026-11-05'); expect(form.amount().value).toBe(String(balance));
        form.typeAmount('350'); form.typeDate('2026-10-05'); expect(form.amount().value).toBe('350');
    });
    it.each(['loan', 'mortgage', 'student_loan', 'other'] as const)('uses the shared owed rule for %s too', type => {
        finance.debts = [card({ type })];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('20'); expect(form.tile('Store Card')).toBe('Store Card$20');
    });
    it('keeps the BNPL provider minimum and locked installment amount unchanged', () => {
        finance.debts = [card({ type: 'bnpl', balance: 50, minPayment: 25 })];
        finance.transactions = [{ ...payment, amount: 25, linkedPlanId: 'plan', linkedInstallmentId: 'i1' }];
        finance.allBNPLPlans = [{ id: 'plan', debtId: 'store', status: 'active', installments: [
            { id: 'i2', dueDate: '2026-11-19', amount: 25, status: 'pending' },
        ] }];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.tile('Store Card')).toBe('Store Card$25');
        expect(form.amount().value).toBe('25'); expect(form.amount().readOnly).toBe(true);
    });
    it('preserves a BNPL provider zero-minimum prefill for installment selection', () => {
        finance.debts = [card({ type: 'bnpl', balance: 50, minPayment: 0 })];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe('0'); expect(form.tile('Store Card')).toBe('Store Card$0');
        expect(form.amount().readOnly).toBe(true);
    });
    describe('a typed amount after another choice (BL-098)', () => {
        const payLater = () => {
            finance.debts = [card(), card({ id: 'later', name: 'Pay Later', type: 'bnpl', balance: 50, minPayment: 25 }), card({ id: 'later2', name: 'Other Later', type: 'bnpl', balance: 30, minPayment: 10 })];
            finance.allBNPLPlans = [{ id: 'plan', debtId: 'later', merchant: 'Shop', status: 'active', installments: [{ id: 'i1', dueDate: '2026-11-19', amount: 25, status: 'pending' }] }];
        };
        it('comes back when the person leaves an installment for a card', () => {
            payLater();
            const form = open(); form.clickTab('Debt'); form.clickTile('Store Card'); form.typeAmount('100');
            form.clickTile('Pay Later'); form.pickInstallment(0); expect(form.amount().value).toBe('25');
            form.clickTile('Store Card'); expect(form.amount().value).toBe('100');
        });
        it('comes back when the installment is taken out of the list again', () => {
            payLater();
            const form = open(); form.clickTab('Debt'); form.clickTile('Store Card'); form.typeAmount('80');
            form.clickTile('Pay Later'); form.pickInstallment(0); form.pickInstallment(-1); expect(form.amount().value).toBe('80');
            form.clickTile('Store Card'); expect(form.amount().value).toBe('80');
        });
        it('gives way to the automatic amount when the person typed nothing', () => {
            payLater();
            const form = open(); form.clickTab('Debt'); form.clickTile('Pay Later'); form.pickInstallment(0);
            form.clickTile('Store Card'); expect(form.amount().value).toBe('20');
        });
        it('does not take the installment to another provider or to a subscription', () => {
            payLater();
            finance.subscriptions = [{ id: 'music', name: 'Music', cost: 12, frequency: 'Monthly', category: 'Fun', renewalDate: '2026-11-20', status: 'active' }];
            const form = open(); form.clickTab('Debt'); form.clickTile('Pay Later'); form.pickInstallment(0);
            form.clickTile('Other Later'); expect(form.amount().value).toBe('10');
            form.clickTile('Pay Later'); form.pickInstallment(0);
            form.clickTab('Subscription'); form.clickTile('Music'); expect(form.amount().value).toBe('12');
        });
        it('stays when an income source is chosen, also in a saved income', () => {
            finance.incomeSources = [{ id: 'job', name: 'Job', type: 'salary', expectedMonthly: 3000 }, { id: 'gig', name: 'Gig', type: 'salary', expectedMonthly: 400 }];
            const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), allowedTabs: ['income'], initialData: { type: 'income' } });
            form.clickTile('Job'); expect(form.amount().value).toBe('3000');
            form.clickTile('Gig'); expect(form.amount().value).toBe('400');
            form.typeAmount('2875.40'); form.clickTile('Job'); expect(form.amount().value).toBe('2875.40');
            form.typeAmount(''); form.clickTile('Job'); expect(form.amount().value).toBe('3000');
            form.clickTile('Gig'); expect(form.amount().value).toBe('400');
            const saved = mount({ transaction: { id: 'in', date: '2026-11-04', amount: 2900, type: 'income', category: 'Job', description: 'Job Payment', sourceId: 'job' } as Transaction, onSave: vi.fn(), onCancel: vi.fn() });
            saved.clickTile('Gig'); expect(saved.amount().value).toBe('2900');
        });
    });
    it.each([['weekly', '125'], ['bi-weekly', '75']] as const)('uses the full %s month schedule rather than one minimum', (frequency, expected) => {
        finance.debts = [card({ type: 'loan', balance: 1000, frequency, startDate: '2026-11-01' })];
        const form = open(); form.clickTab('Debt'); form.clickTile('Store Card');
        expect(form.amount().value).toBe(expected); expect(form.tile('Store Card')).toBe(`Store Card$${expected}`);
    });
});
