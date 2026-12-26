import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Budget, Debt, Transaction } from '../../types';

/** BL-O208-212: real row/page handlers, using the existing Node hook-runner pattern. */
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
    const hooks = { useState, useRef, useMemo, useEffect };
    return { ...actual, ...hooks, default: { ...actual, ...hooks } };
});

const finance = vi.hoisted(() => ({
    transactions: [] as Transaction[], budgets: [] as Budget[], debts: [] as Debt[], get spendingDebts() { return this.debts; },
    monthlyClosures: [], bnplPlansIncludingHistory: [], subscriptions: [],
    budgetIncomeByMonth: { '2026-11': { manualIncome: 3000, incomeSource: 'current' } },
    budgetStrategy: 'zero-based', budgetActive: true,
    updateBudget: vi.fn(), setBudgetStrategy: vi.fn(async () => true), setBudgetActive: vi.fn(async () => true), saveBudgetIncome: vi.fn(async () => true),
    refreshBudgetSpend: () => undefined, isMonthLocked: () => false,
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined,
    useSearchParams: () => [new URLSearchParams('month=2026-11'), () => undefined] }));
const error = vi.hoisted(() => vi.fn());
vi.mock('react-hot-toast', () => ({ default: Object.assign(() => undefined, { error, success: () => undefined }) }));
import BudgetRowItem from '../../components/BudgetRowItem';
import BudgetProgressBar from '../../components/BudgetProgressBar';
import BudgetScreen from '../../pages/Budget';
import { formatBudgetCurrency } from '../currency';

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
function mount(render: () => unknown) {
    runner.slots = []; runner.effects = [];
    let tree: unknown;
    const refresh = () => {
        for (let pass = 0; pass < 50; pass++) {
            runner.index = 0; runner.dirty = false; tree = render();
            for (const effect of runner.effects.splice(0)) effect();
            if (!runner.dirty) return;
        }
        throw new Error('did not settle');
    };
    refresh();
    const find = (predicate: (el: Element) => boolean) => {
        const found = [...walk(tree)].find(predicate);
        if (!found) throw new Error('element not found');
        return found;
    };
    return { refresh, find, text: () => text(tree),
        button: (name: string) => find(el => el.type === 'button' && text(el).includes(name)),
        figure: (label: string) => text(find(el => el.type === 'div' && Array.isArray(el.props.children)
            && el.props.children.some((child: unknown) => text(child) === label))),
    };
}
const row = (changes: Partial<Budget> = {}): Budget => ({ id: 'food', category: 'Food', limit: 400, spent: 0, month: '2026-11', type: 'need', ...changes });
const click = { stopPropagation: () => undefined };
const openEditor = (view: ReturnType<typeof mount>) => {
    view.find(el => el.type === 'div' && el.props.onClick && text(el).startsWith('Target')).props.onClick(click);
    view.refresh();
    return view.find(el => el.type === 'input');
};
beforeEach(() => {
    vi.clearAllMocks(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 5, 12));
    // Model the DOM global that masked the missing lexical declaration.
    vi.stubGlobal('status', '');
    finance.transactions = []; finance.debts = []; finance.budgets = []; finance.budgetActive = true;
    finance.budgetStrategy = 'zero-based';
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('BL-O208 inline target', () => {
    it('opens with the latest dialog limit and unchanged blur calls neither write path', () => {
        let item = row(); const onUpdate = vi.fn();
        const view = mount(() => BudgetRowItem({ item, onUpdate }));
        item = row({ limit: 500 }); view.refresh();
        const input = openEditor(view);
        expect(input.props.value).toBe('500');
        input.props.onBlur(); view.refresh();
        expect(onUpdate).not.toHaveBeenCalled(); expect(finance.updateBudget).not.toHaveBeenCalled();
    });
    it.each([false, true])('unchanged blur writes nothing with override=%s', override => {
        const onUpdate = vi.fn();
        const view = mount(() => BudgetRowItem({ item: row(), ...(override ? { onUpdate } : {}) }));
        openEditor(view).props.onBlur(); view.refresh();
        expect(finance.updateBudget).not.toHaveBeenCalled(); expect(onUpdate).not.toHaveBeenCalled();
    });
    it('saves a changed limit once and reopens with the next current limit', () => {
        let item = row(); const view = mount(() => BudgetRowItem({ item }));
        openEditor(view).props.onChange({ target: { value: '450.10' } }); view.refresh();
        view.find(el => el.type === 'input').props.onBlur(); view.refresh();
        expect(finance.updateBudget).toHaveBeenCalledExactlyOnceWith({ ...item, limit: 450.10 });
        item = row({ limit: 600 }); view.refresh(); expect(openEditor(view).props.value).toBe('600');
    });
    it('unchanged blur does not overwrite a snapshot received while editing', () => {
        let item = row(); const view = mount(() => BudgetRowItem({ item }));
        openEditor(view); item = row({ limit: 500 }); view.refresh();
        view.find(el => el.type === 'input').props.onBlur(); view.refresh();
        expect(finance.updateBudget).not.toHaveBeenCalled();
        expect(openEditor(view).props.value).toBe('500');
    });
});

describe('BL-O211 pure progress display', () => {
    it.each([[400, '$400'], [100.10, '$100.10'], [100.30, '$100.30'], [0.20, '$0.20'],
        [12345.67, '$12,345.67'], [100.30 - 100.10, '$0.20'], [0.1 + 0.2, '$0.30']] as const)
    ('formats %s as %s without changing the value', (amount, expected) => {
        expect(formatBudgetCurrency(amount)).toBe(expected);
    });
    it('shows cents in spent, limit, and overspend', () => {
        const shown = text(BudgetProgressBar({ category: 'Food', spent: 100.30, limit: 100.10 }));
        expect(shown).toContain('$100.30'); expect(shown).toContain('of $100.10'); expect(shown).toContain('$0.20 over');
    });
    it('keeps whole figures compact and ignores subcent floating point overspend', () => {
        expect(text(BudgetProgressBar({ category: 'Food', spent: 0, limit: 400 }))).toContain('$400 left');
        const shown = text(BudgetProgressBar({ category: 'Food', spent: 0.1 + 0.2, limit: 0.3 }));
        expect(shown).not.toContain('Over Budget'); expect(shown).not.toContain(' over');
        expect(shown).not.toContain('-$0');
    });
    it('shows the cents in the closed target and recent activity', () => {
        const view = mount(() => BudgetRowItem({ item: row({ limit: 12345.67 }) }));
        expect(view.text()).toContain('$12,345.67');
    });
});

describe('BL-O212 month filter', () => {
    it('uses the row month and updates count and recent list when the month changes', () => {
        finance.transactions = [
            { id: 'oct1', date: '2026-10-10', category: 'food', type: 'expense', amount: 20, description: 'October one' },
            { id: 'oct2', date: '2026-10-11', category: 'Food', type: 'income', amount: 30, description: 'October refund' },
            { id: 'nov', date: '2026-11-02', category: 'Food', type: 'expense', amount: 80, description: 'November shop' },
        ];
        let item = row({ month: '2026-10' });
        const view = mount(() => BudgetRowItem({ item }));
        expect(view.text()).toContain('2 transactions'); expect(view.text()).toContain('October one');
        expect(view.text()).toContain('October refund'); expect(view.text()).not.toContain('November shop');
        for (const month of ['2026-11', undefined]) {
            item = row({ month }); view.refresh();
            expect(view.text()).toContain('1 transaction'); expect(view.text()).toContain('November shop');
            expect(view.text()).not.toContain('October one');
        }
    });
});

const LIMITS = [1025.93, 1093.13, 580.94];

describe('BL-O209/210 shared page figures', () => {
    const seed = () => {
        finance.budgets = [row(), row({ id: 'rent', category: 'Rent', limit: 2300 }), row({ id: 'fun', category: 'Fun', limit: 100 })];
        finance.debts = [{ id: 'loan', name: 'Car Loan', type: 'loan', balance: 10000, rate: 6, minPayment: 300, dueDate: 15 }];
    };
    it.each(['zero-based', 'envelope', '50-30-20'])('%s wizard includes the same debt allowances as the active screen', async strategy => {
        seed(); finance.budgetStrategy = strategy;
        const view = mount(() => BudgetScreen({}));
        expect(view.figure('Total Allocated')).toContain('$3,100.00');
        expect(view.figure('Left to Budget')).toContain('-$100.00');
        view.button('Change Strategy').props.onClick(); view.refresh();
        const title = { 'zero-based': 'Zero-Based Budgeting', envelope: 'The Envelope System', '50-30-20': '50/30/20 Rule' }[strategy]!;
        await view.find(el => el.type === 'div' && el.props.onClick && text(el).includes(title)).props.onClick(); view.refresh();
        await view.button('Continue to Expenses').props.onClick(); view.refresh();
        expect(view.figure('Allocated')).toContain('$3,100.00');
        expect(view.figure(strategy === 'envelope' ? 'account_balanceFunds to Allocate' : 'account_balanceLeft to Budget')).toContain('-$100.00');
        expect(view.text()).toContain('Reduce allocations by $100.00 to proceed.');
        expect(view.button('Review Budget').props.disabled).toBe(true);
        view.button('Review Budget').props.onClick(); expect(error).toHaveBeenCalledWith('Please balance your budget before proceeding.');
    });
    it('disables Finish on the same deficit as its warning and retains the toast guard', () => {
        seed(); const view = mount(() => BudgetScreen({}));
        expect(view.text()).toContain('Reduce allocations by $100.00 to proceed.');
        const finish = view.button('Finish & Save Budget');
        expect(finish.props.disabled).toBe(true);
        finish.props.onClick(); expect(error).toHaveBeenCalledWith('Please balance your budget before finishing.');
        expect(finance.saveBudgetIncome).not.toHaveBeenCalled(); expect(finance.setBudgetActive).not.toHaveBeenCalled();
    });
    it('a budget balanced to the cent is not over, whatever the floating point residue', () => {
        seed();
        // These and the 300 loan are 3000 to the cent, and a hair above it in floating point.
        finance.budgets = [row({ id: 'a', category: 'A', limit: LIMITS[0] }), row({ id: 'b', category: 'B', limit: LIMITS[1] }), row({ id: 'c', category: 'C', limit: LIMITS[2] })];
        expect(3000 - (LIMITS[0] + LIMITS[1] + LIMITS[2] + 300)).toBeLessThan(0);
        const view = mount(() => BudgetScreen({}));
        expect(view.text()).not.toContain('Reduce allocations by');
        expect(view.text()).not.toContain('-$0.00');
        expect(view.text()).not.toContain('over budget by');
        expect(view.button('Finish & Save Budget').props.disabled).toBe(false);
    });
    it('Go to Dashboard refuses a deficit that arrives after Review', async () => {
        seed(); finance.budgets[1].limit = 2200;
        const view = mount(() => BudgetScreen({}));
        view.button('Change Strategy').props.onClick(); view.refresh();
        await view.find(el => el.type === 'div' && el.props.onClick && text(el).includes('Zero-Based Budgeting')).props.onClick(); view.refresh();
        await view.button('Continue to Expenses').props.onClick(); view.refresh();
        view.button('Review Budget').props.onClick(); view.refresh();
        finance.budgets = finance.budgets.map(b => b.id === 'rent' ? { ...b, limit: b.limit + 500 } : b); view.refresh();
        finance.saveBudgetIncome.mockClear(); finance.setBudgetActive.mockClear();
        await view.button('Go to Dashboard').props.onClick();
        expect(error).toHaveBeenCalledWith('Please balance your budget before finishing.');
        expect(finance.setBudgetActive).not.toHaveBeenCalled();
    });
    it('allows Finish at the ceiling and for spare income', async () => {
        seed(); finance.budgets[1].limit = 2200;
        const view = mount(() => BudgetScreen({}));
        expect(view.button('Finish & Save Budget').props.disabled).toBe(false);
        finance.budgets = finance.budgets.map(b => ({ ...b, limit: b.limit - 1 })); view.refresh();
        expect(view.button('Finish & Save Budget').props.disabled).toBe(false);
        await view.button('Finish & Save Budget').props.onClick();
        expect(finance.saveBudgetIncome).toHaveBeenCalledOnce();
    });
});

