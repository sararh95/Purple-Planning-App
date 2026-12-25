import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';

vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: null, loading: false }) }));
import Login from '../../pages/Login';

const html = renderToStaticMarkup(<Login />);
const words = html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('the sign-in page says only true things (BL-O454)', () => {
    it.each([/\bAI\b/, /2k\+/, /Bank-level/i, /encryption/i, /Trusted by/i, /predictive/i, /behavioral science/i, /path to wealth/i])('does not say %s', claim => {
        expect(words).not.toMatch(claim);
    });
    it('shows no star rating and no made-up users', () => {
        expect(html).not.toContain('lucide-star');
        expect(words).not.toContain('User');
    });
    it('says what the app does, and keeps the ways to sign in and the two links', () => {
        for (const text of ['See your income, spending, bills and debts in one place.', 'You see only your own data', 'Personal budget planner',
            'Continue with Google', 'Email address', 'Password', 'Privacy Policy', 'Terms of Service', 'Welcome Back', 'Purple Planning']) expect(words).toContain(text);
    });
});
