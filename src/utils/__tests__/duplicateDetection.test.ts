import { describe, it, expect } from 'vitest';
import { markDuplicates, duplicateKey } from '../duplicateDetection';

/**
 * Guards BL-O33. The behaviour must match the O(NxM) version it replaced, so these
 * pin the matching rules rather than the speed.
 */

const tx = (date: string, description: string, amount: number) => ({ date, description, amount });

describe('markDuplicates', () => {
    const history = [
        tx('2026-08-01', 'Tesco Metro', 42.5),
        tx('2026-08-03', 'COFFEE SHOP', 3.2)
    ];

    it('marks an exact repeat as a duplicate and leaves it unticked', () => {
        const [row] = markDuplicates([tx('2026-08-01', 'Tesco Metro', 42.5)], history);
        expect(row.isDuplicate).toBe(true);
        expect(row.isSelected).toBe(false);
    });

    it('ticks a genuinely new row', () => {
        const [row] = markDuplicates([tx('2026-08-09', 'Petrol', 60)], history);
        expect(row.isDuplicate).toBe(false);
        expect(row.isSelected).toBe(true);
    });

    it('ignores case in the description, as the original did', () => {
        const [row] = markDuplicates([tx('2026-08-03', 'coffee shop', 3.2)], history);
        expect(row.isDuplicate).toBe(true);
    });

    it('does not match when only the date differs', () => {
        const [row] = markDuplicates([tx('2026-08-02', 'Tesco Metro', 42.5)], history);
        expect(row.isDuplicate).toBe(false);
    });

    it('does not match when only the amount differs', () => {
        const [row] = markDuplicates([tx('2026-08-01', 'Tesco Metro', 42.51)], history);
        expect(row.isDuplicate).toBe(false);
    });

    it('treats sub-cent noise as the same amount', () => {
        // The original used Math.abs(a - b) < 0.01; rounding to cents agrees for
        // every amount at real-money precision.
        const [row] = markDuplicates([tx('2026-08-01', 'Tesco Metro', 42.502)], history);
        expect(row.isDuplicate).toBe(true);
    });

    it('handles empty history and empty input', () => {
        expect(markDuplicates([tx('2026-08-01', 'X', 1)], [])[0].isDuplicate).toBe(false);
        expect(markDuplicates([], history)).toEqual([]);
    });

    it('preserves every other field on the candidate', () => {
        const [row] = markDuplicates([{ ...tx('2026-08-09', 'Petrol', 60), category: 'Transport', confidence: 0.9 }], history);
        expect(row.category).toBe('Transport');
        expect(row.confidence).toBe(0.9);
    });

    it('survives malformed rows on either side', () => {
        const rows = markDuplicates(
            [{ date: null, description: null, amount: null }],
            [{ date: undefined, description: undefined, amount: undefined }]
        );
        // Both collapse to the same empty key, so this is consistent rather than a crash.
        expect(rows[0].isDuplicate).toBe(true);
    });

    it('agrees with the original O(NxM) comparison across a mixed batch', () => {
        const legacy = (candidates: ReturnType<typeof tx>[], existing: ReturnType<typeof tx>[]) =>
            candidates.map(n => existing.some(e =>
                e.date === n.date &&
                e.description.toLowerCase() === n.description.toLowerCase() &&
                Math.abs(e.amount - n.amount) < 0.01
            ));

        const batch = [
            tx('2026-08-01', 'Tesco Metro', 42.5),
            tx('2026-08-01', 'TESCO METRO', 42.5),
            tx('2026-08-03', 'Coffee Shop', 3.2),
            tx('2026-08-04', 'Coffee Shop', 3.2),
            tx('2026-08-01', 'Tesco Metro', 99)
        ];
        expect(markDuplicates(batch, history).map(r => r.isDuplicate)).toEqual(legacy(batch, history));
    });
});

describe('duplicateKey', () => {
    it('is stable for the same transaction', () => {
        expect(duplicateKey(tx('2026-08-01', 'A', 1))).toBe(duplicateKey(tx('2026-08-01', 'a', 1)));
    });
});
