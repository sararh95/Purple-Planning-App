import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Goal, IncomeSource, Transaction } from '../../types';
// Real page/form handlers, using the existing Node hook-runner pattern.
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
    goals: [] as Goal[], incomeSources: [] as IncomeSource[], transactions: [], budgets: [], debts: [], accounts: [], subscriptions: [],
    monthlyClosures: [], allBNPLPlans: [], debtStrategy: 'snowball', isMonthLocked: () => false,
    logIncome: vi.fn(async () => ({ ok: true })), addTransaction: vi.fn(async (_row: Partial<Transaction>, _id?: string) => ({ ok: true })), refreshBudgetSpend: () => undefined,
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('../../config/firebase', () => ({ db: {}, auth: {}, functions: {} }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined, Link: 'a' }));
vi.mock('../../utils/confetti', () => ({ triggerConfetti: () => undefined }));
const error = vi.hoisted(() => vi.fn());
vi.mock('react-hot-toast', () => ({ default: Object.assign(() => undefined, { error, success: () => undefined }) }));
import GoalsScreen from '../../pages/Goals';
import PlanningScreen from '../../pages/Planning';
import { AddExpenseModal } from '../../components/AddExpenseModal';
import SinkingFundCard from '../../components/SinkingFundCard';
import GoalPlanSummary from '../../components/GoalPlanSummary';
import { summarizeIncome } from '../incomeAttribution';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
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
        figure: (label: string) => text(find(el => el.type === 'div' && text(el).includes(label) && Array.isArray(el.props.children)
            && el.props.children.some((child: Element) => child?.type === 'h2'))),
    };
}

const source = (id: string, name: string, type: IncomeSource['type'] = 'salary'): IncomeSource =>
    ({ id, name, type, expectedMonthly: 3000, receivedThisMonth: 0, frequency: 'monthly' });
const income: Transaction = { id: 'pay', type: 'income', amount: 3000, date: '2026-11-05', category: 'Source A', sourceId: 'a', description: 'Paycheck' };
const goal: Goal = { id: 'trip', name: 'Trip Fund', savedAmount: 300.49, targetAmount: 1200.10, monthlyContribution: 100.20, type: 'short-term' };
const submit = async (view: ReturnType<typeof mount>) => { await view.find(el => el.type === 'form').props.onSubmit({ preventDefault() {} }); view.refresh(); };
const pick = (view: ReturnType<typeof mount>, name: string) => { view.button(name).props.onClick(); view.refresh(); };
const edit = (row = income) => {
    const onUpdate = vi.fn(async (_id: string, _updates: Partial<Transaction>) => ({ ok: true as const }));
    const view = mount(() => AddExpenseModal({ transaction: row, onUpdate, onSave: vi.fn(), onCancel: vi.fn() }));
    return { view, onUpdate };
};
beforeEach(() => {
    vi.clearAllMocks();
    finance.goals = [goal]; finance.incomeSources = [source('a', 'Source A'), source('b', 'Source B')];
});

describe('BL-O205 Goals money', () => {
    it('shows saved cents instead of $300, agreeing with the $1699.51 cash remainder', () => {
        expect(mount(() => GoalsScreen({})).figure('Total Saved')).toContain('$300.49');
    });
    it('shows target and monthly cents in totals and active goals', () => {
        const view = mount(() => GoalsScreen({}));
        expect.soft(view.figure('Total Goal Valuation')).toContain('$1,200.10');
        expect.soft(view.figure('Velocity')).toContain('+$100.20');
        expect(view.text()).toContain('Goal: $1,200.10');
    });
    it('keeps whole dollar figures compact', () => {
        finance.goals = [{ ...goal, savedAmount: 300, targetAmount: 1200, monthlyContribution: 100 }];
        const view = mount(() => GoalsScreen({}));
        expect(view.figure('Total Goal Valuation')).toContain('$1,200');
        expect(view.text()).not.toContain('.00');
    });
    it('shows cents in the simulator surplus and target', () => {
        const view = mount(() => GoalsScreen({})); pick(view, 'Simulator');
        expect.soft(view.figure('Projected Surplus')).toContain('$2.19');
        expect(view.text()).toContain('Target: $1,200.10');
    });
    it('keeps two cents on Planning goal figures', () => {
        expect(mount(() => PlanningScreen({})).text()).toContain('$300.49 / $1,200.10');
    });
    it('preserves cents on the sinking fund and its monthly summary', () => {
        const fund = { ...goal, targetDate: '', monthlyContribution: 100.20 };
        expect(text(SinkingFundCard({ fund, onContribute() {}, onEdit() {} }))).toContain('$300.49 / $1,200.10');
        expect(text(GoalPlanSummary({ goal }))).toContain('$100.20/mo');
    });
});

describe('BL-O206 income edit attribution', () => {
    it('moves the source id with the category so B receives 3000 and A receives zero', async () => {
        const { view, onUpdate } = edit(); pick(view, 'Source B'); await submit(view);
        const updates = onUpdate.mock.calls[0][1];
        expect.soft(updates).toMatchObject({ category: 'Source B', sourceId: 'b' });
        const summary = summarizeIncome(finance.incomeSources, [{ ...income, ...updates }]);
        expect(summary.sources.map(s => s.receivedThisMonth)).toEqual([0, 3000]);
        expect(summary.totalReceived).toBe(3000);
    });
    it('keeps the source id on an unrelated edit', async () => {
        const { view, onUpdate } = edit(); await submit(view);
        expect(onUpdate.mock.calls[0][1]).toHaveProperty('sourceId', 'a');
    });
    it('uses the current source label during an unfinished rename without resetting typed money', async () => {
        const { view, onUpdate } = edit(); pick(view, 'Source B');
        view.find(el => el.type === 'input' && el.props.placeholder === '0.00').props.onChange({ target: { value: '123.45' } }); view.refresh();
        finance.incomeSources = [source('a', 'Source A'), { ...source('b', 'Renamed B'), _categoryRename: { from: 'Source B', to: 'Renamed B' } } as IncomeSource];
        view.refresh(); await submit(view);
        expect(onUpdate.mock.calls[0][1]).toMatchObject({ sourceId: 'b', category: 'Renamed B', amount: 123.45 });
    });
    it('preserves a reimbursement category override during a rename', async () => {
        finance.incomeSources = [source('a', 'Refunds', 'reimbursement')];
        const { view, onUpdate } = edit({ ...income, category: 'Food' });
        finance.incomeSources = [{ ...source('a', 'Renamed refunds', 'reimbursement'), _categoryRename: { from: 'Refunds', to: 'Renamed refunds' } } as IncomeSource];
        view.refresh(); await submit(view);
        expect(onUpdate.mock.calls[0][1]).toMatchObject({ sourceId: 'a', category: 'Food' });
    });
    it('finishes an old label when opened after the source name changed but its rename is pending', async () => {
        finance.incomeSources = [{ ...source('a', 'Renamed A'), _categoryRename: { from: 'Source A', to: 'Renamed A' } } as IncomeSource];
        const { view, onUpdate } = edit(); await submit(view);
        expect(onUpdate.mock.calls[0][1]).toMatchObject({ sourceId: 'a', category: 'Renamed A' });
    });
    it('still attributes only unique legacy names, and never reattaches an explicitly unassigned row', () => {
        const rows: Transaction[] = [{ ...income, sourceId: undefined }, { ...income, id: 'other', sourceId: '' }];
        expect(summarizeIncome(finance.incomeSources, rows).sources.map(s => s.receivedThisMonth)).toEqual([3000, 0]);
        expect(summarizeIncome([...finance.incomeSources, source('duplicate', 'Source A')], rows).otherIncome).toBe(6000);
    });
    it('refuses a source deleted while the form was open and writes nothing', async () => {
        const { view, onUpdate } = edit(); pick(view, 'Source B');
        finance.incomeSources = [source('a', 'Source A')]; view.refresh(); await submit(view);
        expect(onUpdate).not.toHaveBeenCalled(); expect(error).toHaveBeenCalled();
    });
    it('keeps an already deleted source id on an unrelated edit, in Other income', async () => {
        const { view, onUpdate } = edit({ ...income, sourceId: 'deleted' }); await submit(view);
        const updates = onUpdate.mock.calls[0][1];
        expect(updates).toHaveProperty('sourceId', 'deleted');
        expect(summarizeIncome(finance.incomeSources, [{ ...income, sourceId: 'deleted', ...updates }]).otherIncome).toBe(3000);
    });
    it('clears an intentionally deselected reimbursement source without a same-name fallback', async () => {
        finance.incomeSources = [source('a', 'Refunds', 'reimbursement'), source('food', 'Food')];
        const { view, onUpdate } = edit({ ...income, category: 'Food' }); pick(view, 'Change Source'); await submit(view);
        const updates = onUpdate.mock.calls[0][1];
        expect(updates).toHaveProperty('sourceId', '');
        const summary = summarizeIncome(finance.incomeSources, [{ ...income, category: 'Food', ...updates }]);
        expect(summary.otherIncome).toBe(3000); expect(summary.sources.map(s => s.receivedThisMonth)).toEqual([0, 0]);
    });
});

describe('BL-O207 income form makes no recurring deposit promise', () => {
    it('offers no income recurrence switch or monthly-repeat promise', () => {
        const view = mount(() => AddExpenseModal({ initialData: { type: 'income' }, onSave: vi.fn(), onCancel: vi.fn() }));
        expect.soft(view.text()).not.toContain('Recurring Income');
        expect(view.text()).not.toContain('This income repeats monthly');
    });
    it('does not label or rewrite an old recurring income row as a new recurrence', async () => {
        const { view, onUpdate } = edit({ ...income, isRecurring: true });
        expect.soft(view.text()).not.toContain('Recurring'); await submit(view);
        expect(onUpdate.mock.calls[0][1]).not.toHaveProperty('isRecurring');
    });
    it('keeps the expense recurrence switch and its saved value', async () => {
        const { view, onUpdate } = edit({ ...income, type: 'expense', sourceId: undefined, category: 'Food', isRecurring: true });
        expect(view.text()).toContain('Recurring Expense'); await submit(view);
        expect(onUpdate.mock.calls[0][1]).toHaveProperty('isRecurring', true);
    });
    it('logs one unassigned deposit without scheduling a recurring income', async () => {
        const view = mount(() => AddExpenseModal({ initialData: { type: 'income', amount: 100 }, onSave: vi.fn(), onCancel: vi.fn() }));
        await submit(view);
        expect(finance.addTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'income', amount: 100, sourceId: '' }), expect.any(String));
        expect(finance.addTransaction.mock.calls[0][0]).not.toHaveProperty('isRecurring');
    });
    it('an old recurring income flag decorates only its recorded date and never projects next month', () => {
        let calendar!: ReturnType<typeof useCalendarEvents>;
        const show = (currentDate: Date) => mount(() => {
            calendar = useCalendarEvents({ currentDate, transactions: [{ ...income, isRecurring: true }], subscriptions: [], debts: [], budgets: [], bnplPlans: [] });
            return null;
        });
        show(new Date(2026, 10, 1));
        expect(calendar.eventsByDay.get(5)).toEqual([expect.objectContaining({ id: 'pay', type: 'income', amount: 3000, isPaid: true })]);
        expect(calendar.monthlyStats.totalExpected).toBe(0);
        show(new Date(2026, 11, 1));
        expect([...calendar.eventsByDay.values()].flat()).toEqual([]);
        expect(calendar.monthlyStats.totalExpected).toBe(0);
    });
});
