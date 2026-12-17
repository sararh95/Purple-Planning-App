import { normaliseCategory } from '../../functions/src/budgetMatching';
import type { Budget } from '../types';
import { resolveBudgetDocumentId } from './budgetId';

type BudgetCreateProblem = { kind: 'duplicate' | 'occupied'; row: Budget; sentence: string };

export const budgetDuplicateSentence = (row: Budget): string =>
    `${row.category} already has a budget this month. Edit that row instead.`;

export function budgetCreateProblem(
    displayedRows: readonly Budget[],
    allRows: readonly Budget[],
    typedName: string,
    month: string,
): BudgetCreateProblem | null {
    const name = normaliseCategory(typedName);
    if (!name) return null;

    const duplicate = displayedRows.find(row => normaliseCategory(row.category) === name);
    if (duplicate) return { kind: 'duplicate', row: duplicate, sentence: budgetDuplicateSentence(duplicate) };

    const id = resolveBudgetDocumentId({ category: typedName, month }, allRows);
    const occupant = allRows.find(row => row.id === id && normaliseCategory(row.category) !== name);
    if (!occupant) return null;

    return {
        kind: 'occupied',
        row: occupant,
        sentence: `This name is linked to your ${occupant.category} budget this month. Rename or edit ${occupant.category} instead.`,
    };
}

export function budgetImportProblem(displayedRows: readonly Budget[], candidate: Budget): Budget | null {
    const name = normaliseCategory(candidate.category);
    return displayedRows.find(row => row.id !== candidate.id && normaliseCategory(row.category) === name) ?? null;
}
