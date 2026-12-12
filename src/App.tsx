import React, { Suspense, lazy } from 'react';
import { FinanceProvider } from './context/FinanceContext';
import { AuthProvider } from './context/AuthContext';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import { ProtectedRoute } from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import { Toaster } from 'react-hot-toast';
import { SkeletonPage } from './components/ui/Skeleton';

// Lazy Load Pages to optimize bundle size
const LoginScreen = lazy(() => import('./pages/Login'));
const DashboardScreen = lazy(() => import('./pages/Dashboard'));
const IncomeScreen = lazy(() => import('./pages/Income'));
const ExpensesScreen = lazy(() => import('./pages/Expenses'));
const PlanningScreen = lazy(() => import('./pages/Planning'));
const GoalsScreen = lazy(() => import('./pages/Goals'));
const BudgetScreen = lazy(() => import('./pages/Budget'));
const MicroSavingsScreen = lazy(() => import('./pages/MicroSavings'));
const DebtCalculatorScreen = lazy(() => import('./pages/DebtCalculator'));
const SinkingFundsScreen = lazy(() => import('./pages/SinkingFunds'));
const SubscriptionsScreen = lazy(() => import('./pages/Subscriptions'));

const SettingsScreen = lazy(() => import('./pages/Settings'));
const OnboardingScreen = lazy(() => import('./pages/Onboarding'));
const ImportStatementScreen = lazy(() => import('./pages/ImportStatement'));
const AIHubScreen = lazy(() => import('./pages/AIHub'));
const PrivacyPolicyScreen = lazy(() => import('./pages/Legal').then(m => ({ default: m.PrivacyPolicy })));
const TermsScreen = lazy(() => import('./pages/Legal').then(m => ({ default: m.TermsOfService })));

// Loading fallback for lazily-loaded routes. Shows the page's shape rather
// than a spinner, so the layout does not jump when the chunk resolves.
const PageLoader = () => (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0f0a15]">
        <SkeletonPage />
    </div>
);

const App: React.FC = () => {
    return (
        <ErrorBoundary>
            <Toaster
                position="top-right"
                toastOptions={{
                    duration: 4000,
                    style: {
                        background: '#1e293b',
                        color: '#fff',
                    },
                    success: {
                        iconTheme: {
                            primary: '#10b981',
                            secondary: '#fff',
                        },
                    },
                    error: {
                        iconTheme: {
                            primary: '#ef4444',
                            secondary: '#fff',
                        },
                    },
                }}
            />
            <AuthProvider>
                <FinanceProvider>
                    <HashRouter>
                        <Suspense fallback={<PageLoader />}>
                            <Routes>
                                <Route path="/" element={<LoginScreen />} />
                                {/* Public legal pages — reachable logged out */}
                                <Route path="/privacy" element={<PrivacyPolicyScreen />} />
                                <Route path="/terms" element={<TermsScreen />} />

                                {/* App Shell Layout (Protected) */}
                                <Route element={<ProtectedRoute />}>
                                    {/* Onboarding - Full Page (No Sidebar) */}
                                    <Route path="/onboarding" element={<OnboardingScreen />} />

                                    {/* App Routes with Sidebar */}
                                    <Route element={<Layout />}>
                                        <Route path="/dashboard" element={<DashboardScreen />} />
                                        <Route path="/income" element={<IncomeScreen />} />
                                        <Route path="/expenses" element={<ExpensesScreen />} />
                                        <Route path="/planning" element={<PlanningScreen />} />
                                        <Route path="/budget" element={<BudgetScreen />} />
                                        <Route path="/goals" element={<GoalsScreen />} />
                                        <Route path="/micro-savings" element={<MicroSavingsScreen />} />
                                        <Route path="/debt" element={<DebtCalculatorScreen />} />
                                        <Route path="/sinking-funds" element={<SinkingFundsScreen />} />
                                        <Route path="/subscriptions" element={<SubscriptionsScreen />} />

                                        {/* /create-goal removed (BL-026): it was a non-functional
                                            mockup; goal creation lives in the Goals page modal. */}
                                        <Route path="/import" element={<ImportStatementScreen />} />
                                        <Route path="/settings" element={<SettingsScreen />} />
                                        <Route path="/ai-hub" element={<AIHubScreen />} />
                                    </Route>
                                </Route>

                                {/* Catch-all: unknown URLs (incl. old /login) go home */}
                                <Route path="*" element={<Navigate to="/" replace />} />
                            </Routes>
                        </Suspense>
                    </HashRouter>
                </FinanceProvider>
            </AuthProvider>
        </ErrorBoundary>
    );
};

export default App;