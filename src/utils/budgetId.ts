import { normaliseCategory } from '../../functions/src/budgetMatching';

/**
 * Budget document IDs.
 *
 * BL-O51: budget ids are built by concatenation — `${category}_${month}` — and
 * handed straight to `doc(db, 'users', uid, 'budgets', id)`. The category is
 * unvalidated free text, so an ordinary name like "Food/Dining" produced the id
 * `Food/Dining_2026-08`. Firestore splits ids on `/`, making that a 5-segment
 * path — an odd count, which is a COLLECTION reference — and `doc()` threw
 * "Invalid document reference". saveData swallowed it (BL-O21) and the budget
 * simply never saved.
 *
 * Why the id stays deterministic rather than becoming a random UUID:
 * `saveData` writes with `setDoc(..., { merge: true })`, so `category_month`
 * IS the idempotency mechanism. Re-running "Auto-Allocate 50/30/20", "Copy last
 * month" or the subscription import updates the same budget instead of adding a
 * second one. A random id would turn every one of those into a duplicate
 * factory.
 *
 * Why NOT encodeURIComponent: it escapes spaces too, and real categories have
 * them — "Dining Out", "Emergency Fund", "Debt Minimums". Encoding those would
 * change the id of every existing budget, orphaning the stored document and
 * silently creating a duplicate beside it. Only `/` is actually illegal here.
 *
 * So: escape `%` first, then `/`. That is injective (nothing else can produce
 * `%2F`), and it leaves every id whose category contains neither character
 * byte-for-byte identical to what is already stored — which is all of them,
 * since a category with `/` could never save in the first place.
 *
 * The other Firestore id rules do not bite: an id cannot be `.` or `..` nor
 * match `__.*__`, but these always carry a `_YYYY-MM` suffix, so none can.
 */

/** Injective escape of the only character Firestore forbids inside an id. */
export const encodeIdSegment = (value: string): string =>
    value.replace(/%/g, '%25').replace(/\//g, '%2F');

/** Reverses encodeIdSegment. Useful when reading a category back out of an id. */
export const decodeIdSegment = (value: string): string =>
    value.replace(/%2F/g, '/').replace(/%25/g, '%');

/**
 * The document id for one month's budget in a category.
 *
 * `month` is a `YYYY-MM` string and is never escaped — it cannot contain `/`.
 */
export const budgetDocId = (category: string, month: string): string =>
    `${encodeIdSegment(category)}_${month}`;


interface BudgetIdentity { id?: string; category: string; month?: string; }

/** New writes share read-side category identity; existing physical IDs never move. */
export const resolveBudgetDocumentId = (budget: BudgetIdentity, existing: readonly BudgetIdentity[]): string => {
    const key = normaliseCategory(budget.category);
    const matching = existing.filter(row => normaliseCategory(row.category) === key && (row.month || '') === (budget.month || ''));
    return matching.find(row => row.id === budget.id)?.id || matching[0]?.id
        || budgetDocId(key, budget.month || 'global');
};
