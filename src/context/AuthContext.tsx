import React, { createContext, useContext, useEffect, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import { User, signInWithPopup, signOut, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification } from 'firebase/auth';
import { auth, googleProvider } from '../config/firebase';
import toast from 'react-hot-toast';

interface AuthContextType {
    user: User | null;
    loading: boolean;
    signInWithGoogle: () => Promise<void>;
    signInWithEmail: (email: string, password: string) => Promise<void>;
    signUpWithEmail: (email: string, password: string) => Promise<void>;
    resetPassword: (email: string) => Promise<void>;
    logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
const signupRefusal = 'Sign-up is by invitation only.';

function isSignupRefusal(error: unknown): boolean {
    return error instanceof FirebaseError
        && (error.code === 'auth/blocking-function-error-response' || error.code === 'auth/internal-error')
        && /"message"\s*:\s*"Sign-up is by invitation only\."/.test(error.message)
        && /"status"\s*:\s*"PERMISSION_DENIED"/.test(error.message);
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);

    // Clear all localStorage data to prevent data leakage between users
    const clearLocalStorage = () => {
        // Clear user-specific data
        localStorage.removeItem('purple_user_name');

        // Clear settings
        localStorage.removeItem('currency');
        localStorage.removeItem('emailNotifications');
        localStorage.removeItem('theme');

        // Clear legacy finance data (if any)
        localStorage.removeItem('finance_transactions');
        localStorage.removeItem('finance_goals');
        localStorage.removeItem('finance_budgets');
        localStorage.removeItem('finance_accounts');
        localStorage.removeItem('finance_subscriptions');
        localStorage.removeItem('finance_debts');
        localStorage.removeItem('finance_sinking_funds');
        localStorage.removeItem('finance_income_sources');

        if (import.meta.env.DEV) console.log("Auth: localStorage cleared");
    };

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
            // If user changes (logout or new login), clear localStorage
            if (user && currentUser && user.uid !== currentUser.uid) {
                // Different user logged in, clear previous user's data
                clearLocalStorage();
            } else if (user && !currentUser) {
                // User logged out, clear their data
                clearLocalStorage();
            }

            setUser(currentUser);
            setLoading(false);
            if (currentUser) {
                if (import.meta.env.DEV) console.log("Auth: User signed in");
            } else {
                if (import.meta.env.DEV) console.log("Auth: User currently signed out");
            }
        });
        return () => unsubscribe();
    }, [user]);

    const signInWithGoogle = async () => {
        try {
            await signInWithPopup(auth, googleProvider);
        } catch (error: any) {
            if (import.meta.env.DEV) console.error("Error signing in with Google");

            // User-friendly error message
            if (isSignupRefusal(error)) {
                toast.error(signupRefusal);
            } else if (error.code === 'auth/popup-closed-by-user') {
                toast.error('Sign-in cancelled');
            } else if (error.code === 'auth/popup-blocked') {
                toast.error('Pop-up blocked. Please allow pop-ups and try again.');
            } else {
                toast.error('Failed to sign in. Please try again.');
            }
        }
    };

    const signInWithEmail = async (email: string, password: string) => {
        try {
            await signInWithEmailAndPassword(auth, email, password);
            toast.success('Welcome back!');
        } catch (error: any) {
            if (import.meta.env.DEV) console.error("Error signing in with email");

            // User-friendly error messages
            if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password') {
                toast.error('Invalid email or password');
            } else if (error.code === 'auth/user-not-found') {
                toast.error('No account found with this email');
            } else if (error.code === 'auth/too-many-requests') {
                toast.error('Too many attempts. Please try again later.');
            } else {
                toast.error('Failed to sign in. Please try again.');
            }
            throw error;
        }
    };

    const signUpWithEmail = async (email: string, password: string) => {
        try {
            const cred = await createUserWithEmailAndPassword(auth, email, password);
            toast.success('Account created successfully!');
            // Fire-and-forget: signup must not fail because the email did.
            sendEmailVerification(cred.user).catch(() => {
                if (import.meta.env.DEV) console.warn('Verification email failed');
            });
        } catch (error: any) {
            if (import.meta.env.DEV) console.error("Error creating account");

            // User-friendly error messages
            if (isSignupRefusal(error)) {
                toast.error(signupRefusal);
            } else if (error.code === 'auth/email-already-in-use') {
                toast.error('An account with this email already exists');
            } else if (error.code === 'auth/weak-password') {
                toast.error('Password should be at least 6 characters');
            } else if (error.code === 'auth/invalid-email') {
                toast.error('Invalid email address');
            } else {
                toast.error('Failed to create account. Please try again.');
            }
            throw error;
        }
    };

    const resetPassword = async (email: string) => {
        // Deliberately vague for both accepted and unknown-account outcomes —
        // don't leak which emails are registered.
        const resetConfirmation = 'If an account exists for that email, a reset link is on its way.';
        try {
            await sendPasswordResetEmail(auth, email);
            toast.success(resetConfirmation);
        } catch (error: any) {
            if (import.meta.env.DEV) console.error('Error sending reset email');
            if (error?.code === 'auth/invalid-email') {
                toast.error('Invalid email address');
            } else if (error?.code === 'auth/user-not-found') {
                toast.success(resetConfirmation);
            } else {
                toast.error('Could not request a password reset. Please try again.');
            }
        }
    };

    const logout = async () => {
        try {
            clearLocalStorage();
            await signOut(auth);
            setUser(null); // Explicitly clear user state to prevent race conditions in Login page redirect
        } catch {
            if (import.meta.env.DEV) console.error("Error signing out");
            toast.error('Failed to sign out. Please try again.');
        }
    };

    return (
        <AuthContext.Provider value={{ user, loading, signInWithGoogle, signInWithEmail, signUpWithEmail, resetPassword, logout }}>
            {!loading && children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) throw new Error('useAuth must be used within an AuthProvider');
    return context;
};
