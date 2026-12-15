import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useFinance } from '../context/FinanceContext';
import { Wallet, ArrowRight, ShieldCheck, Star, Sparkles, Eye, EyeOff, Lock } from 'lucide-react';
import toast from 'react-hot-toast';

const LoginScreen: React.FC = () => {
    const { user, signInWithGoogle, signInWithEmail, signUpWithEmail, resetPassword, loading } = useAuth();
    const { onboardingCompleted, loading: financeLoading } = useFinance();
    const navigate = useNavigate();

    // UI State
    const [isLogin, setIsLogin] = useState(true);
    const [showPassword, setShowPassword] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Form State
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');

    useEffect(() => {
        // Don't navigate until both auth and finance data are loaded.
        // ProtectedRoute owns the onboarding decision from here.
        if (!loading && !financeLoading && user) {
            void navigate('/dashboard');
        }
    }, [user, loading, financeLoading, onboardingCompleted, navigate]);

    const handleEmailPasswordSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        // Basic validation
        if (!email || !password) {
            toast.error('Please fill in all fields');
            return;
        }

        if (password.length < 6) {
            toast.error('Password must be at least 6 characters');
            return;
        }

        setIsSubmitting(true);
        try {
            if (isLogin) {
                await signInWithEmail(email, password);
            } else {
                await signUpWithEmail(email, password);
            }
            // Navigation happens automatically via useEffect
        } catch (error) {
            // Error already handled in AuthContext with toast
        } finally {
            setIsSubmitting(false);
        }
    };

    if (loading) return null;

    return (
        <div className="min-h-screen w-full flex bg-[var(--color-background-main)]">

            {/* LEFT COLUMN: Auth Form (40%) */}
            <div className="w-full lg:w-[45%] xl:w-[40%] flex flex-col justify-center px-8 sm:px-12 lg:px-20 py-12 relative z-10 bg-[var(--color-background-surface)] lg:bg-[var(--color-background-main)]">

                {/* Logo Mobile Only */}
                <div className="lg:hidden flex items-center gap-2 mb-8 text-purple-500 font-black text-xl">
                    <div className="p-2 bg-purple-500/10 rounded-lg"><Wallet size={24} /></div>
                    Purple Planning
                </div>

                <div className="max-w-[420px] mx-auto w-full">

                    <h1 className="text-4xl font-black text-[var(--color-text-main)] mb-3 tracking-tight">
                        {isLogin ? 'Welcome Back' : 'Get Started'}
                    </h1>
                    <p className="text-[var(--color-text-muted)] text-lg mb-8 font-medium">
                        Manage your money intelligently with AI.
                    </p>

                    {/* Toggle */}
                    <div className="p-1 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl flex mb-8">
                        <button
                            onClick={() => setIsLogin(true)}
                            className={`flex-1 py-3 text-sm font-bold rounded-lg transition-all ${isLogin ? 'bg-[var(--color-background-light)] text-[var(--color-text-main)] shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'}`}
                        >
                            Log In
                        </button>
                        <button
                            onClick={() => setIsLogin(false)}
                            className={`flex-1 py-3 text-sm font-bold rounded-lg transition-all ${!isLogin ? 'bg-[var(--color-background-light)] text-[var(--color-text-main)] shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'}`}
                        >
                            Create Account
                        </button>
                    </div>

                    {/* Google Button */}
                    <button
                        onClick={signInWithGoogle}
                        className="w-full py-4 rounded-xl border border-[var(--color-surface-border)] bg-[var(--color-background-light)] hover:bg-[var(--color-surface-border)] transition-all flex items-center justify-center gap-3 group relative overflow-hidden"
                    >
                        <img src="https://www.google.com/favicon.ico" alt="Google" className="w-5 h-5 relative z-10" />
                        <span className="font-bold text-[var(--color-text-main)] relative z-10">Continue with Google</span>
                        <div className="absolute inset-0 bg-gradient-to-r from-transparent via-black/5 dark:via-white/5 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-1000"></div>
                    </button>

                    {/* Divider */}
                    <div className="flex items-center gap-4 my-8">
                        <div className="h-px bg-[var(--color-surface-border)] flex-1"></div>
                        <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-widest">or continue with email</span>
                        <div className="h-px bg-[var(--color-surface-border)] flex-1"></div>
                    </div>

                    {/* Email/Pass Form */}
                    <form onSubmit={handleEmailPasswordSubmit} className="space-y-5">
                        {!isLogin && <p className="text-sm text-[var(--color-text-muted)]">Sign-up is by invitation. Invited people sign up with Google.</p>}
                        <div className="space-y-2">
                            <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Email address</label>
                            <input
                                type="email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="name@example.com"
                                disabled={isSubmitting}
                                required
                                className="w-full h-14 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-xl px-4 font-medium text-[var(--color-text-main)] placeholder:text-[var(--color-text-muted)]/50 focus:border-purple-500 focus:outline-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            />
                        </div>

                        <div className="space-y-2">
                            <div className="flex justify-between">
                                <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Password</label>
                                {isLogin && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!email) {
                                                toast.error('Enter your email above first');
                                                return;
                                            }
                                            resetPassword(email);
                                        }}
                                        className="text-xs font-bold text-purple-500 hover:text-purple-400"
                                    >
                                        Forgot Password?
                                    </button>
                                )}
                            </div>
                            <div className="relative">
                                <input
                                    type={showPassword ? "text" : "password"}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder="••••••••"
                                    disabled={isSubmitting}
                                    required
                                    minLength={6}
                                    className="w-full h-14 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-xl px-4 font-medium text-[var(--color-text-main)] placeholder:text-[var(--color-text-muted)]/50 focus:border-purple-500 focus:outline-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword(!showPassword)}
                                    disabled={isSubmitting}
                                    className="absolute right-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] disabled:opacity-50"
                                >
                                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                            </div>
                        </div>

                        <button
                            type="submit"
                            disabled={isSubmitting}
                            className="w-full h-14 bg-primary hover:bg-primary-dark text-white font-bold rounded-xl shadow-[0_0_20px_rgba(139,92,246,0.3)] hover:shadow-[0_0_30px_rgba(139,92,246,0.5)] transition-all transform active:scale-[0.98] mt-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none"
                        >
                            {isSubmitting ? (isLogin ? 'Signing in...' : 'Creating account...') : (isLogin ? 'Log In' : 'Create Account')}
                        </button>
                    </form>

                    <div className="mt-8 flex items-center justify-center gap-2 text-[var(--color-text-muted)]">
                        <Lock size={14} />
                        <span className="text-xs font-medium">Bank-level security & encryption</span>
                    </div>

                    <div className="mt-12 flex justify-between text-xs text-[var(--color-text-muted)] font-medium">
                        <a href="#/privacy" className="hover:text-[var(--color-text-main)]">Privacy Policy</a>
                        <span className="opacity-20">•</span>
                        <a href="#/terms" className="hover:text-[var(--color-text-main)]">Terms of Service</a>
                    </div>
                </div>
            </div>

            {/* RIGHT COLUMN: Hero (60%) - Hidden on mobile */}
            <div className="hidden lg:flex flex-1 relative bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] overflow-hidden items-center justify-center p-20 transition-colors duration-300">
                {/* Background Effects */}
                <div className="absolute inset-0">
                    <div className="absolute top-[-20%] right-[-10%] w-[80%] h-[80%] bg-purple-600/5 dark:bg-purple-600/10 rounded-full blur-[150px]"></div>
                    <div className="absolute bottom-[-20%] left-[-10%] w-[80%] h-[80%] bg-blue-600/5 dark:bg-blue-600/10 rounded-full blur-[150px]"></div>
                    {/* Abstract Waves Suggestion */}
                    <div className="absolute inset-0 opacity-20" style={{ backgroundImage: 'radial-gradient(circle at 50% 50%, rgba(139, 92, 246, 0.1) 0%, transparent 50%)', backgroundSize: '100% 100%' }}></div>

                    {/* SVG WAVE PATTERN (Simulating the wavy lines) */}
                    <svg className="absolute inset-0 w-full h-full opacity-30" preserveAspectRatio="none">
                        <path d="M0,0 C300,300 800,0 1200,400 L1200,1000 L0,1000 Z" fill="url(#grad1)" />
                        <defs>
                            <linearGradient id="grad1" x1="0%" y1="0%" x2="100%" y2="0%">
                                <stop offset="0%" className="stop-color-purple-900/0 dark:stop-color-[#2e1065]" stopOpacity="0" />
                                <stop offset="100%" className="stop-color-purple-500/20 dark:stop-color-[#7c3aed]" stopOpacity="0.2" />
                            </linearGradient>
                        </defs>
                    </svg>
                </div>

                {/* Brand Header */}
                <div className="absolute top-12 left-12 flex items-center gap-3">
                    <div className="p-2.5 bg-gradient-to-br from-purple-600 to-indigo-600 rounded-xl shadow-lg shadow-purple-900/20 dark:shadow-purple-900/50">
                        <Wallet className="text-white" size={24} />
                    </div>
                    <span className="text-xl font-black text-[var(--color-text-main)] tracking-tight">Purple Planning</span>
                </div>

                {/* Content */}
                <div className="relative z-10 max-w-xl">
                    <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-purple-500/10 border border-purple-500/20 text-purple-600 dark:text-purple-400 text-xs font-bold uppercase tracking-wider mb-8">
                        <Sparkles size={12} /> AI Powered Finance
                    </div>

                    <h2 className="text-6xl font-black text-[var(--color-text-main)] leading-[1.1] mb-8 tracking-tight">
                        Achieve financial <br />
                        <span className="text-transparent bg-clip-text bg-gradient-to-r from-slate-500 to-slate-900 dark:from-slate-200 dark:to-slate-500">freedom</span> through <br />
                        behavioral science.
                    </h2>

                    <p className="text-lg text-[var(--color-text-muted)] leading-relaxed mb-12 max-w-lg">
                        Purple Planning analyzes your spending habits and builds a personalized path to wealth using advanced predictive models.
                    </p>

                    {/* Trust Badges */}
                    <div className="flex items-center gap-6">
                        <div className="flex -space-x-4">
                            {[1, 2, 3].map((i) => (
                                <div key={i} className="size-10 rounded-full border-2 border-white dark:border-[#0f0a15] bg-[var(--color-surface-border)] flex items-center justify-center text-xs font-bold text-[var(--color-text-main)] relative z-10">
                                    <div className="absolute inset-0 bg-gradient-to-br from-purple-500/10 to-blue-500/10 dark:from-purple-500/20 dark:to-blue-500/20"></div>
                                    <span className="relative">User</span>
                                </div>
                            ))}
                            <div className="size-10 rounded-full border-2 border-[var(--color-background-light)] dark:border-[var(--color-background-dark)] bg-primary-dark flex items-center justify-center text-xs font-bold text-white z-20">
                                2k+
                            </div>
                        </div>
                        <div>
                            <div className="flex text-yellow-500 mb-1">
                                {[1, 2, 3, 4, 5].map(i => <Star key={i} size={14} fill="currentColor" />)}
                            </div>
                            <div className="text-xs font-bold text-[var(--color-text-muted)]">Trusted by early adopters</div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default LoginScreen;