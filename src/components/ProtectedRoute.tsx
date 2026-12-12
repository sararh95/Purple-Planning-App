import { Navigate, Outlet, useLocation } from 'react-router-dom';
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

export const ProtectedRoute = () => {
    const { user, loading } = useAuth();
    const { onboardingCompleted, loading: financeLoading, syncError } = useFinance();
    const location = useLocation();

    if (!loading && user && syncError) {
        return <div role="alert" className="p-6">
            <p>{syncError}</p>
            <button type="button" onClick={() => window.location.reload()}>Refresh</button>
        </div>;
    }
    if (loading || financeLoading) return <AppLoading />;

    if (!user) {
        return <Navigate to="/" replace state={{ from: location }} />;
    }

    const needsOnboarding = !onboardingCompleted && !SKIP_ONBOARDING;

    if (needsOnboarding && location.pathname !== '/onboarding') {
        return <Navigate to="/onboarding" replace />;
    }

    // Don't let already-onboarded users re-enter the wizard by URL.
    if (!needsOnboarding && location.pathname === '/onboarding') {
        return <Navigate to="/dashboard" replace />;
    }

    return <Outlet />;
};
