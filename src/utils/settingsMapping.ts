/**
 * The shape of user settings, and how a stored document maps into it.
 *
 * This lives in `utils/` rather than beside `useSettings` for one reason: it has
 * to be unit-testable. `hooks/useSettings.ts` imports `config/firebase`, which
 * calls `getAuth()` at module load, so importing the hook from a test drags in
 * Firebase and fails on any machine without a real API key — which is every CI
 * runner (`auth/invalid-api-key`). Everything here is pure.
 */

export interface UserSettings {
    userName?: string;
    currency: string;
    emailNotifications: boolean;
    theme: 'light' | 'dark';
    microSavings?: {
        isActive: boolean;
        maxDaily: number;
        buffer: number;
        targetGoalId?: string;
    };
    /**
     * The Debt Manager's saved payoff plan (BL-O116).
     *
     * The plan itself is never stored — it is derived from the debts, and storing
     * a copy would go stale the moment a balance moved. These three inputs are
     * the whole of what the user chose; feeding them back into the simulator
     * reproduces the same plan against current balances.
     */
    payoffPlan?: {
        strategy: 'snowball' | 'avalanche' | 'hybrid';
        extraPayment: number;
        oneTimePayment: number;
    };
}

export const DEFAULT_SETTINGS: UserSettings = {
    userName: undefined,
    currency: 'USD',
    emailNotifications: false,
    theme: 'dark',
    microSavings: { isActive: false, maxDaily: 5, buffer: 100 }
};

/**
 * Reads a stored settings document into `UserSettings`.
 *
 * This is an ALLOW-LIST, and deliberately so: the same Firestore document also
 * carries FinanceContext's fields (`budgetStrategy`, `onboardingCompleted`, ...),
 * and this hook must not claim to own them.
 *
 * The cost of an allow-list is that a field added to `UserSettings` but not
 * added here is written happily by `updateSettings` (which merges whatever it is
 * handed) and then dropped on the next read — the save appears to work and the
 * value never comes back. `payoffPlan` did exactly that when it was added
 * (BL-O131); the companion test pins every key so the next one cannot.
 */
export const mapSettingsDoc = (data: Record<string, any> | undefined | null): UserSettings => ({
    userName: data?.userName ?? DEFAULT_SETTINGS.userName,
    currency: data?.currency ?? DEFAULT_SETTINGS.currency,
    emailNotifications: data?.emailNotifications ?? DEFAULT_SETTINGS.emailNotifications,
    theme: data?.theme === 'light' ? 'light' : 'dark',
    microSavings: data?.microSavings ?? DEFAULT_SETTINGS.microSavings,
    payoffPlan: data?.payoffPlan ?? DEFAULT_SETTINGS.payoffPlan
});
