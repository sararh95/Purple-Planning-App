import { describe, expect, it } from 'vitest';
import type { Budget } from '../../types';
import { budgetCreateProblem, budgetImportProblem } from '../budgetDuplicate';
import { dashboardBudgets } from '../dashboardData';

const current = '2026-12';
const past = '2026-11';
const food: Budget = { id: `Food_${current}`, category: 'Food', month: current, limit: 300, spent: 0, type: 'need' };
const global = { ...food, id: 'food_global', category: 'food', month: undefined };
const renamed = { ...food, id: `food_${current}`, category: 'Groceries' };
const check = (rows: Budget[], name: string, month = current) =>
    budgetCreateProblem(dashboardBudgets(rows, [], month, current), rows, name, month);

describe('budgetCreateProblem', () => {
    it.each(['Food', 'FOOD', ' food '])('refuses %j using the displayed category spelling', name => {
        expect(check([food], name)).toEqual({
            kind: 'duplicate', row: food, sentence: 'Food already has a budget this month. Edit that row instead.',
        });
    });

    it('matches a category that contains a slash', () => {
        expect(check([{ ...food, category: 'Food/Dining' }], ' food/dining ')?.kind).toBe('duplicate');
    });

    it('selects the requested month and shows legacy globals in the current month only', () => {
        const other = { ...food, id: `Brew_${past}`, category: 'Brew', month: past };
        const rows = [other, global, food];
        expect(check(rows, 'Brew')).toBeNull();
        expect(check(rows, 'Food', past)).toBeNull();
        expect(check([other, global], 'Food')?.row).toEqual(global);
        expect(check(rows, 'Food')?.row).toEqual(food);
    });

    it('uses the one row the dashboard shows when two stored rows have the same name', () => {
        const other = { ...food, id: `food_${current}`, category: ' FOOD ' };
        expect(check([other, food], 'Food')?.sentence).toBe(' FOOD  already has a budget this month. Edit that row instead.');
    });

    it.each(['Food', ' FOOD '])('refuses %j when its destination belongs to a renamed budget', name => {
        expect(check([renamed], name)).toEqual({
            kind: 'occupied', row: renamed,
            sentence: 'This name is linked to your Groceries budget this month. Rename or edit Groceries instead.',
        });
    });

    it('uses the duplicate message for the name shown on a renamed row', () => {
        expect(check([renamed], 'Groceries')?.kind).toBe('duplicate');
    });

    it('allows the original name in another month', () => {
        expect(check([renamed], 'Food', '2027-01')).toBeNull();
    });

    it('does not mark a destination occupied when its category matches', () => {
        expect(budgetCreateProblem([], [food], ' food ', current)).toBeNull();
    });

    it('allows a new category and leaves empty categories to form validation', () => {
        expect(check([], 'Food')).toBeNull();
        expect(check([food], '')).toBeNull();
        expect(check([food], '   ')).toBeNull();
    });
});

describe('budgetImportProblem', () => {
    it('distinguishes another row with the same name from the displayed global itself', () => {
        const displayed = { ...global, id: 'Food_global', category: 'Food' };
        expect(budgetImportProblem([displayed], { ...displayed, id: 'scan_FOOD', category: 'FOOD' })).toBe(displayed);
        expect(budgetImportProblem([displayed], displayed)).toBeNull();
    });
});
