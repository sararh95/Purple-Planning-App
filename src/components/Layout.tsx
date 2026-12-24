import React, { useEffect, Suspense } from 'react';
import { Link, Outlet, useLocation, useMatch, useNavigate } from 'react-router-dom';
import ErrorBoundary from './ErrorBoundary';
import Sidebar from './Sidebar';
import { SkeletonPage } from './ui/Skeleton';
import { useFinance } from '../context/FinanceContext';
import { useAuth } from '../context/AuthContext';
import { getDaysUntilRenewal } from '../utils/subscriptionUtils';
import { isSubscriptionActiveOn } from '../utils/subscriptionStatus';
import { getTodayLocalDateString } from '../utils/dateUtils';
import toast from 'react-hot-toast';
import RecurringConfirmationModal from './RecurringConfirmationModal';

const Layout: React.FC = () => {
    const { onboardingCompleted, loading, subscriptions } = useFinance();
    const { user } = useAuth();
    const location = useLocation();
    const isDashboard = useMatch('/dashboard') !== null;
    const navigate = useNavigate();

    // Onboarding redirects now live solely in ProtectedRoute.


    // Check for upcoming subscription renewals
    useEffect(() => {
        if (loading || subscriptions.length === 0) return;

        // Use session storage to ensure we only show this once per session/refresh
        if (sessionStorage.getItem('hasCheckedRenewals')) return;

        // Live ones only. Announcing the "upcoming renewal" of something the
        // user has cancelled is the app contradicting them to their face.
        const todayStr = getTodayLocalDateString();
        const upcoming = subscriptions.filter(s => {
            if (!isSubscriptionActiveOn(s, todayStr)) return false;
            const days = getDaysUntilRenewal(s.renewalDate);
            return days >= 0 && days <= 3;
        });

        if (upcoming.length > 0) {
            const names = upcoming.map(s => s.name).join(', ');
            toast(`Upcoming Renewals: ${names}`, {
                icon: '📅',
                duration: 6000,
                className: 'max-md:[overflow-wrap:anywhere]',
                style: {
                    background: '#2e1065', // dark purple
                    color: '#fff',
                    border: '1px solid #7e22ce'
                }
            });
            sessionStorage.setItem('hasCheckedRenewals', 'true');
        }
    }, [subscriptions, loading]);

    return (
        <div className="flex h-screen w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] font-display text-[var(--color-text-main)] transition-colors duration-300">
            <Sidebar />
            <div className="flex flex-col flex-1 h-full relative z-0 pt-[60px] lg:pt-0">
                <RecurringConfirmationModal />
                {/* BL-O13: the only Suspense boundary used to sit outside Layout in
                    App.tsx, so a lazily-loaded page replaced the ENTIRE viewport while
                    it downloaded — the sidebar vanished and came back on every first
                    visit to a route. This inner boundary catches those routes first
                    (React uses the nearest one), so the shell stays put and only the
                    content area swaps. The outer boundary stays where it is: it still
                    covers Login, Privacy, Terms and Onboarding, which render outside
                    this Layout. */}
                <ErrorBoundary
                    key={location.pathname}
                    pageRecovery={
                        <>
                            {/* A page file that failed to load stays failed until the app
                                reloads, for example in a tab left open across a release. */}
                            <p className="mt-2 text-sm text-[var(--color-text-muted)]">Refresh to get the latest version of the app.</p>
                            <div className="mt-6 flex flex-wrap gap-3">
                                <button
                                    type="button"
                                    onClick={() => window.location.reload()}
                                    className="rounded-lg bg-purple-600 px-6 py-3 font-semibold text-white hover:bg-purple-700"
                                >
                                    Refresh
                                </button>
                                <Link
                                    to={isDashboard ? '/income' : '/dashboard'}
                                    className="inline-flex rounded-lg border border-[var(--color-surface-border)] px-6 py-3 font-semibold"
                                >
                                    {isDashboard ? 'Go to Income' : 'Go to Dashboard'}
                                </Link>
                            </div>
                        </>
                    }
                >
                    <Suspense fallback={<SkeletonPage />}>
                        <Outlet />
                    </Suspense>
                </ErrorBoundary>
            </div>
        </div>
    );
};

export default Layout;
