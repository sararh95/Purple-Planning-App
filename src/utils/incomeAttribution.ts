import type { IncomeSource, Transaction } from '../types';

/** IDs are authoritative; an empty ID explicitly means Other income.
 * Only legacy rows with no ID may fall back to a unique name. */
export function incomeSourceFor(row: Pick<Transaction, 'sourceId' | 'category'>, sources: IncomeSource[]) {
    if (row.sourceId !== undefined) return sources.find(source => source.id === row.sourceId);
    const matches = sources.filter(source => source.name.trim().toLowerCase() === row.category.trim().toLowerCase());
    return matches.length === 1 ? matches[0] : undefined;
}

export function summarizeIncome(sources: IncomeSource[], rows: Transaction[]) {
    const totals = new Map<string, number>();
    let total = 0;
    let other = 0;
    for (const row of rows) {
        if (row.type !== 'income') continue;
        const amount = Math.round(row.amount * 100);
        total += amount;
        const source = incomeSourceFor(row, sources);
        if (source) totals.set(source.id, (totals.get(source.id) || 0) + amount);
        else other += amount;
    }
    return { totalReceived: total / 100, otherIncome: other / 100,
        sources: sources.map(source => ({ ...source, receivedThisMonth: (totals.get(source.id) || 0) / 100 })) };
}
