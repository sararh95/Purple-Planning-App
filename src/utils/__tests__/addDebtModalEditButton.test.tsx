import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Debt } from '../../types';

/**
 * H8, `BL-O151`: in edit mode the debt form's submit button said
 * "Add Student Loan" (or "Add <type>"), though it saves changes to an existing
 * debt.
 *
 * Renders the real AddDebtModal. A server render runs no effects, and the form
 * reaches its edit step only through its prefill effect, so `useEffect` here
 * runs each effect once, during render, for each set of dependencies. The
 * setters it calls belong to the component being rendered, which React's
 * server renderer allows: it renders the component again with the new state.
 */
const ranEffects = vi.hoisted(() => new Set<string>());
vi.mock('react', async importOriginal => {
    const actual = await importOriginal<typeof import('react')>();
    const useEffect = (effect: () => void | (() => void), deps?: readonly unknown[]) => {
        const key = `${effect.toString()}|${JSON.stringify(deps ?? null)}`;
        if (ranEffects.has(key)) return;
        ranEffects.add(key);
        effect();
    };
    return { ...actual, useEffect, default: { ...actual, useEffect } };
});
const finance = vi.hoisted(() => ({
    debts: [] as unknown[], allBNPLPlans: [] as unknown[],
    addDebt: async () => true, updateDebt: async () => true, editDebt: async () => true,
    addBNPLPlan: async () => true, updateBNPLPlan: async () => undefined,
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
// The real shell portals into document.body. The form inside it is under test.
vi.mock('../../components/modals/Modal', () => ({ default: ({ header, children }: { header?: React.ReactNode; children: React.ReactNode }) => <div>{header}{children}</div> }));
import AddDebtModal from '../../components/AddDebtModal';

const loan: Debt = {
    id: 'loan', name: 'Grad Loan', type: 'student_loan', balance: 10000, rate: 5, minPayment: 0, dueDate: 15, frequency: 'monthly',
    studentLoanDetails: { disbursementDate: '2024-11-05', status: 'in_school', originalPrincipal: 10000 },
};
const card: Debt = { id: 'amex', name: 'Amex', type: 'credit_card', balance: 2000, rate: 20, minPayment: 25 };

const submitLabel = (debt: Debt) => {
    finance.debts = [debt];
    const html = renderToStaticMarkup(<AddDebtModal isOpen onClose={() => undefined} editingDebt={debt} />);
    const button = html.match(/<button type="submit"[^>]*>([\s\S]*?)<\/button>/);
    expect(button, 'the edit form should render its submit button').toBeTruthy();
    return button![1].replace(/<!-- -->/g, '').trim();
};

describe('AddDebtModal submit button in edit mode (H8, BL-O151)', () => {
    beforeEach(() => { ranEffects.clear(); });

    it('says Save Changes when editing a student loan', () => {
        expect(submitLabel(loan)).toBe('Save Changes');
    });
    it('says Save Changes when editing any other debt type', () => {
        expect(submitLabel(card)).toBe('Save Changes');
    });
});
