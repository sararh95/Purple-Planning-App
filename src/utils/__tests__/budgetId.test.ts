import { describe, it, expect } from 'vitest';
import { budgetDocId, encodeIdSegment, decodeIdSegment, resolveBudgetDocumentId } from '../budgetId';

/**
 * Guards BL-O51 — a `/` in a category name broke the save.
 *
 * `Food/Dining_2026-08` made a 5-segment Firestore path, which is a COLLECTION
 * reference, so `doc()` threw "Invalid document reference" and the budget never
 * saved. saveData swallowed the throw (BL-O21) so the user saw only a generic
 * toast.
 *
 * The two properties that matter are pulled out as their own tests below:
 * ids must never contain `/`, and ids for ordinary category names must be
 * UNCHANGED — otherwise the fix silently orphans every budget already stored.
 */

describe('budgetDocId — the bug', () => {
    it('never emits a slash, whatever the category', () => {
        for (const category of ['Food/Dining', '/', 'a/b/c/d', 'Bills / Utilities']) {
            expect(budgetDocId(category, '2026-08')).not.toContain('/');
        }
    });

    it('keeps the id to exactly two path-safe pieces', () => {
        // The failure was an ODD segment count. An id with no slash is always
        // one segment, so the document path stays even.
        expect(budgetDocId('Food/Dining', '2026-08').split('/')).toHaveLength(1);
    });
});

describe('budgetDocId — must not orphan existing budgets', () => {
    it('leaves ordinary names byte-for-byte unchanged', () => {
        // These are real categories from src/utils/categories.ts. If the encoding
        // ever alters them, every stored budget loses its document.
        expect(budgetDocId('Groceries', '2026-08')).toBe('Groceries_2026-08');
        expect(budgetDocId('Dining Out', '2026-08')).toBe('Dining Out_2026-08');
        expect(budgetDocId('Emergency Fund', '2026-01')).toBe('Emergency Fund_2026-01');
        expect(budgetDocId('Debt Minimums', '2025-12')).toBe('Debt Minimums_2025-12');
    });

    it('does not escape spaces — this is why encodeURIComponent was rejected', () => {
        expect(budgetDocId('Home Maintenance', '2026-08')).not.toContain('%20');
    });
});

describe('encodeIdSegment is injective', () => {
    it('keeps a slash and an underscore name apart', () => {
        // A naive `/` -> `_` slug would collapse these onto one document and
        // setDoc(merge:true) would silently blend two categories together.
        expect(encodeIdSegment('Food/Dining')).not.toBe(encodeIdSegment('Food_Dining'));
    });

    it('keeps a literal %2F apart from a real slash', () => {
        expect(encodeIdSegment('a%2Fb')).not.toBe(encodeIdSegment('a/b'));
    });

    it('round-trips', () => {
        for (const s of ['Food/Dining', 'Food_Dining', '100%', 'a%2Fb', 'Dining Out', '']) {
            expect(decodeIdSegment(encodeIdSegment(s))).toBe(s);
        }
    });
});

describe('budgetDocId — shape', () => {
    it('is deterministic, which is what makes setDoc(merge) idempotent', () => {
        expect(budgetDocId('Groceries', '2026-08')).toBe(budgetDocId('Groceries', '2026-08'));
    });

    it('separates months', () => {
        expect(budgetDocId('Groceries', '2026-08')).not.toBe(budgetDocId('Groceries', '2026-09'));
    });

    it('cannot produce the reserved ids Firestore rejects', () => {
        // '.' , '..' and /__.*__/ are illegal. The month suffix makes them
        // unreachable, but pin it so a future change to the shape is caught.
        for (const category of ['.', '..', '__proto__']) {
            const id = budgetDocId(category, '2026-08');
            expect(id).not.toBe('.');
            expect(id).not.toBe('..');
            expect(/^__.*__$/.test(id)).toBe(false);
        }
    });
});


describe('normalized write identity without migrating existing records', () => {
    it('preserves an existing ID and separates global and monthly identities', () => {
        const existing = [{ id: 'legacy', category: 'FOOD', month: '2026-09' }, { id: 'global-legacy', category: 'Food' }];
        expect(resolveBudgetDocumentId({ category: ' food ', month: '2026-09' }, existing)).toBe('legacy');
        expect(resolveBudgetDocumentId({ category: ' food ' }, existing)).toBe('global-legacy');
        expect(resolveBudgetDocumentId({ category: 'Food', month: '2026-10' }, existing)).toBe('food_2026-10');
    });
    it('gives reserved global category names a safe deterministic suffix', () => {
        expect(resolveBudgetDocumentId({ category: '.' }, [])).toBe('._global');
        expect(resolveBudgetDocumentId({ category: '__proto__' }, [])).toBe('__proto___global');
    });
});
