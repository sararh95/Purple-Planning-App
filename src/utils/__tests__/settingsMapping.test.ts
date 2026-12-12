import { describe, it, expect } from 'vitest';
// Imported from the pure module, NOT from `hooks/useSettings` — that hook pulls
// in `config/firebase`, which calls `getAuth()` at module load and throws
// `auth/invalid-api-key` on any runner without real credentials.
import { mapSettingsDoc, DEFAULT_SETTINGS, UserSettings } from '../settingsMapping';

/**
 * Guards BL-O131.
 *
 * `useSettings` reads the stored document through an allow-list, because the
 * same Firestore document also holds FinanceContext's fields and this hook must
 * not claim to own them. The hazard is the other direction: `updateSettings`
 * merges whatever it is handed, so a key that exists on `UserSettings` but is
 * missing from the reader WRITES fine and then disappears on the next read.
 *
 * That is not a visible failure. The toast says saved, Firestore holds the
 * value, and the app shows the default forever. `payoffPlan` shipped that way
 * for exactly one test run before this test existed.
 */

describe('mapSettingsDoc', () => {
    /**
     * The real guard. Every key on `UserSettings` must survive the round trip;
     * a new key added to the interface and forgotten in the mapper fails here.
     *
     * The sample deliberately uses non-default values throughout — a value equal
     * to the default would pass even if the mapper dropped it.
     */
    const stored: Required<Pick<UserSettings, keyof UserSettings>> = {
        userName: 'Sara',
        currency: 'GBP',
        emailNotifications: true,
        theme: 'light',
        microSavings: { isActive: true, maxDaily: 9, buffer: 250, targetGoalId: 'g1' },
        payoffPlan: { strategy: 'snowball', extraPayment: 700, oneTimePayment: 1200 }
    };

    it('reads back every field that UserSettings declares', () => {
        const mapped = mapSettingsDoc(stored) as unknown as Record<string, unknown>;

        for (const key of Object.keys(stored) as (keyof UserSettings)[]) {
            expect(
                mapped[key],
                `"${key}" is on UserSettings but missing from mapSettingsDoc's allow-list, ` +
                `so it saves successfully and then vanishes on the next read`
            ).toEqual(stored[key]);
        }
    });

    it('ignores fields owned by other writers of the same document', () => {
        const mapped = mapSettingsDoc({
            ...stored,
            budgetStrategy: '50-30-20',
            onboardingCompleted: true
        }) as unknown as Record<string, unknown>;

        expect(mapped.budgetStrategy).toBeUndefined();
        expect(mapped.onboardingCompleted).toBeUndefined();
    });

    it('falls back to defaults for a document that is missing everything', () => {
        expect(mapSettingsDoc({})).toEqual(DEFAULT_SETTINGS);
    });

    it('survives a missing document', () => {
        expect(mapSettingsDoc(undefined)).toEqual(DEFAULT_SETTINGS);
        expect(mapSettingsDoc(null)).toEqual(DEFAULT_SETTINGS);
    });

    it('treats any theme that is not "light" as dark', () => {
        // The mapper narrows a free-text field to the two the app supports.
        expect(mapSettingsDoc({ theme: 'light' }).theme).toBe('light');
        expect(mapSettingsDoc({ theme: 'dark' }).theme).toBe('dark');
        expect(mapSettingsDoc({ theme: 'banana' }).theme).toBe('dark');
        expect(mapSettingsDoc({}).theme).toBe('dark');
    });

    it('keeps a stored false rather than replacing it with the default', () => {
        // `??` and `||` differ here: emailNotifications defaults to false, but a
        // stored `false` must still read as a stored value, not a fallback.
        expect(mapSettingsDoc({ emailNotifications: false }).emailNotifications).toBe(false);
        expect(mapSettingsDoc({ emailNotifications: true }).emailNotifications).toBe(true);
    });

    it('keeps a zero extra payment in a saved plan', () => {
        // A plan of "minimums only, nothing extra" is a real choice, and every
        // number in it is falsy. `||` anywhere in the mapper would lose it.
        const plan = { strategy: 'avalanche' as const, extraPayment: 0, oneTimePayment: 0 };
        expect(mapSettingsDoc({ payoffPlan: plan }).payoffPlan).toEqual(plan);
    });
});
