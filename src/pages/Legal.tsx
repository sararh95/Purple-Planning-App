import React from 'react';
import { Link } from 'react-router-dom';
import { Wallet, ArrowLeft } from 'lucide-react';

/**
 * Public legal pages (Phase 2 roadmap: the login footer linked to "#" dead
 * ends). Written honestly for a personal finance app on Firebase — replace
 * with lawyer-reviewed text before any commercial launch.
 */

const LegalShell: React.FC<{ title: string; updated: string; children: React.ReactNode }> = ({ title, updated, children }) => (
    <div className="min-h-screen bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] text-[var(--color-text-main)]">
        <div className="max-w-3xl mx-auto px-6 py-12">
            <div className="flex items-center justify-between mb-10">
                <div className="flex items-center gap-2 text-purple-500 font-black text-lg">
                    <div className="p-2 bg-purple-500/10 rounded-lg"><Wallet size={20} /></div>
                    Purple Planning
                </div>
                <Link to="/" className="flex items-center gap-1 text-sm font-bold text-purple-500 hover:text-purple-400">
                    <ArrowLeft size={16} /> Back to app
                </Link>
            </div>
            <h1 className="text-3xl font-black mb-2">{title}</h1>
            <p className="text-sm text-[var(--color-text-muted)] mb-8">Last updated: {updated}</p>
            <div className="space-y-6 text-[15px] leading-relaxed text-[var(--color-text-main)]/90 [&_h2]:text-lg [&_h2]:font-bold [&_h2]:mt-8 [&_h2]:mb-2">
                {children}
            </div>
        </div>
    </div>
);

const LegalContact = () => {
    const contactEmail = import.meta.env.VITE_CONTACT_EMAIL;

    return (
        <>
            <h2>Contact</h2>
            <p>
                Questions or requests: {contactEmail ? (
                    <a className="text-purple-500" href={`mailto:${contactEmail}`}>{contactEmail}</a>
                ) : 'contact the app owner.'}
            </p>
        </>
    );
};


export const PrivacyPolicy: React.FC = () => (
    <LegalShell title="Privacy Policy" updated="July 8, 2026">
        <p>
            Purple Planning is a personal finance planning application. This policy
            explains what data the app stores and how it is used.
        </p>
        <h2>What we store</h2>
        <p>
            The financial information you enter — transactions, budgets, goals,
            accounts, subscriptions, debts, income sources, and settings — is stored
            in Google Firebase (Cloud Firestore) under your account, in Google Cloud
            data centers in the United States. Your login is handled by Firebase
            Authentication (Google Sign-In or email/password; passwords are never
            visible to us). Files you upload for statement import are stored in
            Firebase Storage under your account and are only readable by you.
        </p>
        <h2>How your data is used</h2>
        <p>
            Your data is used solely to provide the app's features to you. When you
            use an AI feature (insights, chat, categorization, statement parsing),
            the relevant data is processed by Google's Gemini API to generate the
            response, subject to Google's API terms. Your data is never sold, shared
            with advertisers, or used for marketing.
        </p>
        <h2>Access and control</h2>
        <p>
            Only your authenticated account can read or write your data — enforced
            by Firestore security rules. You can download a complete copy of your
            data at any time from Settings → Export Your Data. To delete your
            account and data, use the options in Settings or contact the app owner as
            described below.
        </p>
        <h2>Security</h2>
        <p>
            Data is encrypted in transit (TLS) and at rest by Google Cloud. Daily
            backups with 7-day retention protect against data loss.
        </p>
        <LegalContact />
    </LegalShell>
);

export const TermsOfService: React.FC = () => (
    <LegalShell title="Terms of Service" updated="July 8, 2026">
        <p>By using Purple Planning, you agree to these terms.</p>
        <h2>What Purple Planning is</h2>
        <p>
            Purple Planning is a personal finance planning and tracking tool. It is
            provided as-is, without warranties of any kind.
        </p>
        <h2>Not financial advice</h2>
        <p>
            Nothing in this app — including AI-generated insights, projections,
            debt-payoff simulations, and budgeting suggestions — constitutes
            financial, investment, tax, or legal advice. Calculations are estimates
            based on the data you enter. Always verify important numbers and consult
            a qualified professional for significant financial decisions.
        </p>
        <h2>Your responsibilities</h2>
        <p>
            You are responsible for the accuracy of the data you enter, for keeping
            your login credentials secure, and for using the app lawfully.
        </p>
        <h2>Service availability</h2>
        <p>
            The service may change, be interrupted, or be discontinued at any time.
            You can export your data at any moment from Settings.
        </p>
        <h2>Limitation of liability</h2>
        <p>
            To the maximum extent permitted by law, Purple Planning and its operator
            are not liable for any damages arising from use of the app, including
            financial decisions made based on its output.
        </p>
        <LegalContact />
    </LegalShell>
);
