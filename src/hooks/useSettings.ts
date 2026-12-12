import { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { db } from '../config/firebase';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { UserSettings, DEFAULT_SETTINGS, mapSettingsDoc } from '../utils/settingsMapping';

/**
 * SETTINGS CONSOLIDATION
 *
 * Previously the app had TWO settings documents:
 *   - settings/preferences      (FinanceContext: strategies, onboarding, and the
 *                                userName written by Onboarding)
 *   - settings/userPreferences  (this hook: theme, currency, microSavings…)
 *
 * That split is why the name entered during onboarding never showed in the
 * sidebar, and why "Delete all data" left settings behind. Everything now
 * lives in ONE document: settings/preferences.
 *
 * Run scripts/migrate-settings.mjs once (see MIGRATION_STEPS.md) to merge the
 * legacy userPreferences doc into preferences for existing users.
 */
const SETTINGS_DOC = 'preferences';

// Shape, defaults and document mapping live in `utils/settingsMapping` so they
// can be unit-tested without importing `config/firebase` (BL-O131). Re-exported
// here so existing importers of this module are unaffected.
export type { UserSettings } from '../utils/settingsMapping';
export { DEFAULT_SETTINGS, mapSettingsDoc } from '../utils/settingsMapping';

const applyTheme = (theme: 'light' | 'dark') => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
};

export const useSettings = () => {
    const { user } = useAuth();
    const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!user) {
            setLoading(false);
            return;
        }

        const ref = doc(db, 'users', user.uid, 'settings', SETTINGS_DOC);
        const unsubscribe = onSnapshot(ref, (snap) => {
            if (snap.exists()) {
                const data = snap.data();
                const next = mapSettingsDoc(data);
                setSettings(next);
                applyTheme(next.theme);
            } else {
                // New user: seed defaults with merge so we never clobber
                // fields another writer (e.g. completeOnboarding) adds first.
                setDoc(ref, DEFAULT_SETTINGS, { merge: true }).catch(error => {
                    // Deliberately quiet: the user did not ask for anything here,
                    // and the defaults are already applied in local state.
                    console.error('[useSettings] Failed to seed default settings', error);
                });
            }
            setLoading(false);
        });

        return () => unsubscribe();
    }, [user]);

    const updateSettings = async (updates: Partial<UserSettings>): Promise<boolean> => {
        if (!user) return false;

        const previous = settings;
        setSettings(prev => ({ ...prev, ...updates }));
        // Applied BEFORE the await: the theme should switch the instant it is
        // toggled, not after a Firestore round-trip. Rolled back below if the
        // write fails.
        if (updates.theme) applyTheme(updates.theme);

        try {
            // IMPORTANT: write only the changed fields with merge — the old code
            // wrote the whole settings object, which could stomp fields written
            // concurrently by FinanceContext into the same document.
            await setDoc(
                doc(db, 'users', user.uid, 'settings', SETTINGS_DOC),
                updates,
                { merge: true }
            );
            return true;
        } catch (error) {
            // This used to be uncaught, so a rejected write became an unhandled
            // rejection and the optimistic state above stood — the UI showed the
            // new setting indefinitely while the stored one never changed.
            console.error('[useSettings] Failed to save settings', error);
            toast.error('Failed to save settings.');
            // Revert ONLY the keys this call changed. Restoring the whole object
            // captured before the await would also undo anything the settings
            // listener applied, or a concurrent update to a different field,
            // during the round-trip.
            const reverted = (Object.keys(updates) as (keyof UserSettings)[]).reduce<Partial<UserSettings>>(
                (acc, key) => ({ ...acc, [key]: previous[key] }),
                {}
            );
            setSettings(prev => ({ ...prev, ...reverted }));
            if (updates.theme) applyTheme(previous.theme);
            return false;
        }
    };

    return { settings, updateSettings, loading };
};
