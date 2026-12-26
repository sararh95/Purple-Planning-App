import React, { type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BudgetScreen from '../../pages/Budget';
import AddBudgetModal from '../../components/AddBudgetModal';
import ImportGlobalBudgetsModal from '../../components/ImportGlobalBudgetsModal';
import type { Budget, Transaction } from '../../types';
import { getCurrentMonthId } from '../index';

// Drive the real page handlers through the buttons and modal props without
// rendering children or connecting FinanceContext to Firebase.
const state = vi.hoisted(() => ({
    slots: new Map<number, unknown>(),
    index: 0,
    budgets: [] as Budget[],
    transactions: [] as Transaction[],
    addBudget: vi.fn<(budget: Budget) => Promise<boolean>>(),
    error: vi.fn(),
    success: vi.fn(),
}));

vi.mock('react', async importOriginal => {
    const real = await importOriginal<typeof React & { default: typeof React }>();
    return {
        ...real,
        default: { ...real.default, useEffect: () => {}, useRef: (current: unknown) => ({ current }) },
        useMemo: (factory: () => unknown) => factory(),
        useState(initial: unknown) {
            const index = state.index++;
            if (!state.slots.has(index)) state.slots.set(index, typeof initial === 'function' ? initial() : initial);
            return [state.slots.get(index), (value: unknown) => state.slots.set(index, value)];
        },
    };
});

vi.mock('react-router-dom', async importOriginal => ({
    ...await importOriginal<typeof import('react-router-dom')>(),
    useNavigate: () => vi.fn(),
    useSearchParams: () => [new URLSearchParams(), vi.fn()],
}));

vi.mock('../../context/FinanceContext', () => ({
    useFinance: () => ({
        budgets: state.budgets, transactions: state.transactions, addBudget: state.addBudget,
        budgetActive: true, budgetStrategy: 'envelope', budgetIncomeByMonth: {},
        debts: [], spendingDebts: [], monthlyClosures: [], subscriptions: [], bnplPlansIncludingHistory: [],
        isMonthLocked: () => false,
    }),
}));

vi.mock('react-hot-toast', () => ({ default: { error: state.error, success: state.success } }));

type Props = { children?: ReactNode; onClick?: () => void };
const render = () => {
    state.index = 0;
    const page = BudgetScreen({});
    if (!React.isValidElement<Props>(page)) throw new Error('Expected the Budget page');
    return page;
};

function clickButton(label: string) {
    const find = (node: ReactNode): (() => void) | undefined => {
        for (const child of React.Children.toArray(node)) {
            if (!React.isValidElement<Props>(child)) continue;
            const text = React.Children.toArray(child.props.children).filter(value => typeof value === 'string').join('').trim();
            if (child.type === 'button' && text === label) return child.props.onClick;
            const nested = find(child.props.children);
            if (nested) return nested;
        }
    };
    const click = find(render());
    expect(click, `button ${label}`).toBeTypeOf('function');
    click?.();
}

function modal<P extends object>(component: React.FC<P>): P {
    const child = React.Children.toArray(render().props.children).find(node => React.isValidElement(node) && node.type === component);
    if (!React.isValidElement<P>(child)) throw new Error(`Expected ${component.name}`);
    return child.props;
}

const month = getCurrentMonthId();
const displayed: Budget = { id: 'Food_global', category: 'Food', limit: 300, spent: 0, type: 'need' };
const candidate: Budget = { ...displayed, id: 'food_global', category: 'food' };
const occupied: Budget = { ...displayed, id: `food_${month}`, category: 'Groceries', month };

describe('Budget page duplicate wiring', () => {
    beforeEach(() => {
        state.slots.clear();
        state.budgets = [];
        state.transactions = [];
        state.addBudget.mockReset().mockResolvedValue(true);
        state.error.mockClear();
        state.success.mockClear();
    });

    it('keeps Add Budget open and never calls addBudget for a displayed name', async () => {
        state.budgets = [displayed];
        clickButton('Add Want');
        expect.soft(await modal(AddBudgetModal).onSave(candidate)).toBe(false);
        expect.soft(state.addBudget).not.toHaveBeenCalled();
        expect(state.error).toHaveBeenCalledWith('Food already has a budget this month. Edit that row instead.');
    });

    it('calls addBudget for a new category', async () => {
        clickButton('Add Want');
        expect(await modal(AddBudgetModal).onSave(candidate)).toBe(true);
        expect(state.addBudget).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ category: 'food', month }));
    });

    it('skips a different global with the same displayed name without calling addBudget', async () => {
        state.budgets = [displayed, candidate];
        clickButton('Import');
        await modal(ImportGlobalBudgetsModal).onImport([candidate]);
        expect.soft(state.addBudget).not.toHaveBeenCalled();
        expect(state.error).toHaveBeenCalledWith('Food already has a budget this month. Edit that row instead.');
    });

    it('skips the displayed global when its destination id belongs to a renamed budget', async () => {
        state.budgets = [displayed, occupied];
        clickButton('Import');
        await modal(ImportGlobalBudgetsModal).onImport([displayed]);
        expect.soft(state.addBudget).not.toHaveBeenCalled();
        expect(state.error).toHaveBeenCalledWith('This name is linked to your Groceries budget this month. Rename or edit Groceries instead.');
    });

    it('imports the displayed global when the destination is free', async () => {
        state.budgets = [displayed];
        clickButton('Import');
        expect(await modal(ImportGlobalBudgetsModal).onImport([displayed])).toBe(true);
        expect(state.addBudget).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ category: 'Food', month }));
        expect(state.error).not.toHaveBeenCalled();
    });

    it('keeps Import Categories open without a success toast when every selected name is refused', async () => {
        state.budgets = [displayed, occupied];
        clickButton('Import');
        const result = await modal(ImportGlobalBudgetsModal).onImport([displayed]);
        expect.soft(result, 'all-refused import stays open').toBe(false);
        expect.soft(state.success, 'no success toast for a refused import').not.toHaveBeenCalled();
        expect(state.addBudget).not.toHaveBeenCalled();
        expect(state.error).toHaveBeenCalledWith('This name is linked to your Groceries budget this month. Rename or edit Groceries instead.');
    });
});
