/**
 * Duplicate detection for statement import.
 *
 * BL-O33. This was `newTransactions.map()` wrapping `transactions.some()`, so every
 * imported row was compared against the entire history, calling `.toLowerCase()` on
 * both sides of every comparison. A 200-row statement against two years of history
 * is roughly 400,000 comparisons and 800,000 string allocations, on the main thread
 * while the user waits.
 *
 * One `Set` is built from the existing history, then each imported row is a single
 * lookup: O(N + M) instead of O(N x M), and each description is lowercased once
 * rather than once per comparison.
 *
 * ON THE AMOUNT TOLERANCE
 * The original compared `Math.abs(a - b) < 0.01`, which cannot be a hash key.
 * Rounding both sides to whole cents makes the comparison exact and hashable, and
 * agrees with the original for every amount already at cent precision — which bank
 * statements are. The one difference is amounts straddling a half-cent boundary
 * (10.004 vs 10.006 matched before and do not now); that cannot arise from a real
 * statement, and treating sub-cent noise as identical was never the intent.
 */

export interface DuplicateCandidate {
    date?: string | null;
    description?: string | null;
    amount?: number | null;
}

/**
 * The identity used to decide "this is the same transaction": same day, same
 * description ignoring case, same amount to the cent.
 */
export const duplicateKey = (tx: DuplicateCandidate): string =>
    `${tx?.date ?? ''}|${(tx?.description ?? '').toLowerCase()}|${Math.round((tx?.amount ?? 0) * 100)}`;

/**
 * Marks each candidate as a duplicate of something already in `existing`.
 *
 * `isSelected` mirrors `!isDuplicate`, preserving the original behaviour: rows that
 * look new are ticked for import, rows that look like repeats are not.
 */
export const markDuplicates = <T extends DuplicateCandidate>(
    candidates: readonly T[],
    existing: readonly DuplicateCandidate[]
): (T & { isDuplicate: boolean; isSelected: boolean })[] => {
    const seen = new Set<string>();
    for (const tx of existing) seen.add(duplicateKey(tx));

    return candidates.map(candidate => {
        const isDuplicate = seen.has(duplicateKey(candidate));
        return { ...candidate, isDuplicate, isSelected: !isDuplicate };
    });
};
