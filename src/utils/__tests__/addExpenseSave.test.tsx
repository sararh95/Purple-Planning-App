import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Account, Debt, Transaction } from '../../types';

/**
 * What Add Expense SENDS when a person clicks through it: the real component,
 * its real click and submit handlers, and the payload handed to `onSave` or
 * `onUpdate`.
 *
 * No DOM library is installed (see `addExpensePaidFrom.test.tsx`), and a static
 * render cannot click. So `react`'s hooks are swapped for a small runner below:
 * it calls the component as a function, keeps each hook's value in call order,
 * runs effects after each pass, and passes again until nothing changes. The
 * component, its handlers and every helper it calls are the real code. The
 * Playwright specs (`tests/debt-tab-click.spec.ts`) prove the same in a browser.
 */
const runner = vi.hoisted(() => ({
    slots: [] as { value?: unknown; deps?: unknown[]; ran?: boolean }[],
    index: 0,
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
    const useEffect = (effect: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (!s.ran || changed(s.deps, deps)) { s.ran = true; s.deps = deps; runner.effects.push(effect); }
    };
    const hooks = { useState, useRef, useMemo, useEffect, useLayoutEffect: useEffect };
    return { ...actual, ...hooks, default: { ...actual, ...hooks } };
});

const finance = vi.hoisted(() => ({
    budgets: [], subscriptions: [], incomeSources: [], allBNPLPlans: [] as unknown[],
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
    const settle = () => {
        for (let pass = 0; pass < 50; pass++) {
            runner.index = 0;
            runner.dirty = false;
            tree = AddExpenseModal(props);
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
        /** A tab in the tab bar: Expense, Debt, Subscription, Income. */
        clickTab(label: string) { find(el => el.type === 'button' && !el.props.type && text(el) === label, `${label} tab`).props.onClick(); settle(); },
        /** A tile in a picker, by the name printed on it: a debt, or a category. */
        clickTile(name: string) { find(el => el.type === 'button' && el.props.type === 'button' && [...walk(el.props.children)].some(t => (t.type === 'p' || t.type === 'span') && text(t) === name), `${name} tile`).props.onClick(); settle(); },
        typeDate(value: string) { find(el => el.type === 'input' && el.props.type === 'date', 'Date').props.onChange({ target: { value } }); settle(); },
        typeAmount(value: string) { find(el => el.type === 'input' && el.props.placeholder === '0.00', 'Amount').props.onChange({ target: { value } }); settle(); },
        selectedDebt() { return [...walk(tree)].filter(el => el.type === 'button' && el.props.style?.background).map(text); },
        async submit() { await find(el => el.type === 'form', 'form').props.onSubmit({ preventDefault: () => undefined }); settle(); },
    };
}

const visa: Debt = { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 605, minPayment: 35, rate: 22.99 };
const checking: Account = { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2365 };
// What Pay Now saves for a $35 Visa payment from Checking (J2 F3, step 1).
const payment: Transaction = { id: 'pay', date: '2026-11-04', amount: 35, principalAmount: 35, category: 'Debt Repayment', description: 'Payment to Visa Rewards ',
    type: 'expense', isRecurring: false, linkedDebtId: 'visa', sourceAccountId: 'checking' };
// What Pay Now prefills (`Expenses.tsx` handlePayDebt).
const payNow: Partial<Transaction> = { amount: 35, category: 'Debt Repayment', description: 'Payment to Visa Rewards ', date: '2026-11-04', type: 'expense', linkedDebtId: 'visa' };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 4, 12));
    finance.debts = [visa];
    finance.accounts = [checking];
    finance.transactions = [payment];
    finance.allBNPLPlans = [];
    toasts.error = [];
});
afterEach(() => { vi.useRealTimers(); });

/**
 * H9, `BL-O183`: one click on the Debt tab, already open, cleared the chosen
 * debt. Saved, an edited card payment lost its link: the card went back up by
 * the payment while the cash stayed gone, and the form said it was updated. A
 * new payment saved as an ordinary expense.
 */
describe('Add Expense: a click on the open Debt tab keeps the debt (H9, BL-O183)', () => {
    it('editing a card payment keeps its link to the card', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: payment });
        // H17: this month's minimum is paid, so the tile now prints $0 owed.
        expect(form.selectedDebt()).toEqual(['Visa Rewards$0']);
        form.clickTab('Debt');
        expect.soft(form.selectedDebt()).toEqual(['Visa Rewards$0']);
        form.typeAmount('40');
        await form.submit();
        expect(onUpdate).toHaveBeenCalledTimes(1);
        expect(onUpdate.mock.calls[0]).toEqual(['pay', expect.objectContaining({ amount: 40, principalAmount: 40, linkedDebtId: 'visa', sourceAccountId: 'checking' })]);
    });

    it('a new payment from Pay Now stays a payment to the card', async () => {
        finance.transactions = []; // Pay Now's $35 preset is generated before this month's payment.
        const onSave = vi.fn(async (_expense: Record<string, unknown>) => ({ ok: true as const }));
        const form = mount({ onSave, onCancel: vi.fn(), initialData: payNow });
        form.clickTab('Debt');
        await form.submit();
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({ amount: 35, principalAmount: 35, linkedDebtId: 'visa', category: 'Visa Rewards' }));
    });
});

describe('Add Expense: the Debt tab refuses a save with no debt chosen (H9, BL-O183)', () => {
    it('refuses a new payment, and writes nothing', async () => {
        const onSave = vi.fn(async (_expense: Record<string, unknown>) => ({ ok: true as const }));
        const form = mount({ onSave, onCancel: vi.fn() });
        form.clickTab('Debt');
        form.typeAmount('40');
        await form.submit();
        expect(onSave).not.toHaveBeenCalled();
        expect(toasts.error).toEqual(['Choose the debt this payment is for. To save it as an ordinary expense, use the Expense tab.']);
    });

    it('refuses an edit that would drop the link, and writes nothing', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: payment });
        // Away to another tab and back: the debt is cleared, on purpose.
        form.clickTab('Subscription');
        form.clickTab('Debt');
        expect(form.selectedDebt()).toEqual([]);
        await form.submit();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(toasts.error).toEqual(['Choose the debt this payment is for. To save it as an ordinary expense, use the Expense tab.']);
    });

    it('still saves an edit moved to the Expense tab on purpose, as an ordinary expense', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: payment });
        form.clickTab('Expense');
        form.typeAmount('40');
        form.clickTile('Other');
        await form.submit();
        expect(onUpdate).toHaveBeenCalledTimes(1);
        const [, updates] = onUpdate.mock.calls[0];
        expect(updates).toEqual(expect.objectContaining({ amount: 40, category: 'Other', sourceAccountId: 'checking' }));
        // The link and the principal are cleared on purpose, as before.
        expect(Object.hasOwn(updates, 'linkedDebtId') && updates.linkedDebtId === undefined).toBe(true);
        expect(Object.hasOwn(updates, 'principalAmount') && updates.principalAmount === undefined).toBe(true);
    });
});

const klarna: Debt = { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 230, minPayment: 140, rate: 0, bnplPlans: [] };
const sofa = { id: 'sofa', debtId: 'klarna', userId: 'u', merchant: 'QA Sofa', status: 'active', frequency: 'monthly', startDate: '2026-10-01', apr: 0,
    totalAmount: 200, remainingBalance: 150, installments: [
        { id: 's1', amount: 50, dueDate: '2026-10-01', status: 'paid', paidDate: '2026-10-01' }, { id: 's2', amount: 50, dueDate: '2026-10-15', status: 'pending' },
        { id: 's3', amount: 50, dueDate: '2026-11-30', status: 'pending' }, { id: 's4', amount: 50, dueDate: '2026-12-25', status: 'pending' }] };
// An ordinary $50 expense from Checking (J1 F4).
const catchUp: Transaction = { id: 'catch-up', date: '2026-11-04', amount: 50, category: 'Shopping', description: 'QA Klarna catch-up', type: 'expense', isRecurring: false, sourceAccountId: 'checking' };
// What Pay on an installment saves (`payBNPLInstallment`).
const installmentPayment: Transaction = { id: 'bnpl_s1', date: '2026-10-01', amount: 50, category: 'Debt', description: 'BNPL Payment: QA Sofa', type: 'expense', isRecurring: false,
    linkedDebtId: 'klarna', linkedPlanId: 'sofa', linkedInstallmentId: 's1', sourceAccountId: 'checking' };
// What the edit used to save from `catchUp`: a Klarna payment with no plan and no installment.
const payingNothing: Transaction = { ...catchUp, principalAmount: 50, category: 'QA Klarna', description: 'Payment for QA Klarna', linkedDebtId: 'klarna' };
const NO_INSTALLMENT = 'A BNPL payment must pay an installment, and an edit cannot choose one. To pay one, press Pay on the installment in the provider\'s card on Expenses, or add a new payment on the Debt tab.';

/**
 * H10, `BL-O184` (bug hunt J1, finding F4): an ordinary expense, edited onto the
 * Debt tab with a BNPL provider chosen, saved as "Payment for QA Klarna" with
 * no plan and no installment. The server moves nothing for it, while client
 * screens count it as a Klarna payment. A new payment already needs an
 * installment ("Choose a pending BNPL installment."); the edit had no check.
 */
describe('Add Expense: an edit cannot make a BNPL payment that pays no installment (H10, BL-O184)', () => {
    beforeEach(() => {
        finance.debts = [visa, klarna];
        finance.allBNPLPlans = [sofa];
        finance.transactions = [catchUp, installmentPayment];
    });

    it('refuses an ordinary expense edited into a payment to a BNPL provider, and writes nothing', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: catchUp });
        form.clickTab('Debt');
        form.clickTile('QA Klarna');
        expect(form.selectedDebt()).toEqual(['QA Klarna$140']);
        await form.submit();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(toasts.error).toEqual([NO_INSTALLMENT]);
    });

    it('does not save again a row that already pays a BNPL provider with no installment', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        finance.transactions = [payingNothing, installmentPayment];
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: payingNothing });
        expect(form.selectedDebt()).toEqual(['QA Klarna$140']);
        form.typeDate('2026-11-03');
        await form.submit();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(toasts.error).toEqual([NO_INSTALLMENT]);
    });

    it('still saves a date change on a payment that pays an installment', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: installmentPayment });
        form.typeDate('2026-10-02');
        await form.submit();
        expect(toasts.error).toEqual([]);
        expect(onUpdate).toHaveBeenCalledTimes(1);
        expect(onUpdate.mock.calls[0]).toEqual(['bnpl_s1', expect.objectContaining({ amount: 50, date: '2026-10-02', linkedDebtId: 'klarna' })]);
    });

    it('still saves an ordinary expense edited into a card payment', async () => {
        const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
        const form = mount({ onSave: vi.fn(), onCancel: vi.fn(), onUpdate, transaction: catchUp });
        form.clickTab('Debt');
        form.clickTile('Visa Rewards');
        await form.submit();
        expect(toasts.error).toEqual([]);
        expect(onUpdate.mock.calls[0]).toEqual(['catch-up', expect.objectContaining({ amount: 50, principalAmount: 50, linkedDebtId: 'visa', sourceAccountId: 'checking' })]);
    });
});
