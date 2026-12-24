import { Navigate, Outlet, useLocation, useMatch } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useFinance } from '../context/FinanceContext';
import { SkeletonPage } from './ui/Skeleton';

/**
 * ProtectedRoute is now the ONLY place that decides auth + onboarding routing.
 *
 * Delete the redirect useEffects in Layout.tsx and the onboarding branch in
 * Login.tsx (Login should only do: if user → navigate('/dashboard'); this
 * component takes it from there). Also remove the `import.meta.env.DEV`
 * force-complete in FinanceContext so onboarding is testable locally.
 *
 * The old `email.includes('test')` backdoor is gone — it let ANY email
 * containing "test" (protest@…, attestation@…) skip onboarding in production.
 * For QA runs, set VITE_SKIP_ONBOARDING=true in the environment instead.
 */
const SKIP_ONBOARDING = import.meta.env.VITE_SKIP_ONBOARDING === 'true';

/**
 * This gate is the longest wait in the app — it holds until BOTH auth and the
 * first Firestore snapshot resolve. A bare spinner for that whole window gives
 * no sense of what is coming, so it shows the shape of the page instead.
 */
const AppLoading = () => (
    <div className="min-h-screen bg-[var(--color-background-light)] dark:bg-[#0f0a15]">
        <SkeletonPage />
    </div>
);

const FinanceRecovery = ({ message, role }: { message: string; role: 'alert' | 'status' }) => {
    const { logout } = useAuth();
    return (
        <div className="min-h-screen p-6 flex items-center justify-center bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] text-[var(--color-text-main)]">
            <div role={role} className="w-full max-w-md rounded-2xl border border-[var(--color-surface-border)] bg-[var(--color-background-surface)] p-6 text-center">
                <p>{message}</p>
                <div className="mt-6 flex flex-wrap justify-center gap-3">
                    <button type="button" onClick={() => window.location.reload()} className="rounded-lg bg-purple-600 px-6 py-3 font-semibold text-white hover:bg-purple-700">Refresh</button>
                    <button type="button" onClick={() => { void logout(); }} className="rounded-lg border border-[var(--color-surface-border)] px-6 py-3 font-semibold">Sign out</button>
                </div>
            </div>
        </div>
    );
};

export const ProtectedRoute = () => {
    const { user, loading } = useAuth();
    const { onboardingCompleted, onboardingConfirmed, loading: financeLoading, syncError } = useFinance();
    const location = useLocation();
    const onSetupRoute = useMatch('/onboarding');

    if (!loading && user && syncError) {
        return <FinanceRecovery message={syncError} role="alert" />;
    }
    if (loading || financeLoading) return <AppLoading />;

    if (!user) {
        return <Navigate to="/" replace state={{ from: location }} />;
    }

    if (!SKIP_ONBOARDING && !onboardingConfirmed) {
        return <FinanceRecovery message="Waiting for a connection to check your setup." role="status" />;
    }

    const needsOnboarding = !onboardingCompleted && !SKIP_ONBOARDING;

    if (needsOnboarding && !onSetupRoute) {
        return <Navigate to="/onboarding" replace />;
    }

    // Don't let already-onboarded users re-enter the wizard by URL.
    if (!needsOnboarding && onSetupRoute) {
        return <Navigate to="/dashboard" replace />;
    }

    return <Outlet />;
};
