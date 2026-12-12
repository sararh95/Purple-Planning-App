import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BNPLPlan, Debt, Transaction } from '../../types';
import { missingPaymentPlan, missingPaymentProvider } from './missingBNPLPayment.fixture';

// Run the real page's hooks and handlers, delivering snapshots after Delete.
// Like bnplRefundDialog.test.tsx, this needs no DOM dependency.
const runner = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[], dirty: false }));
vi.mock('react', async original => {
    const actual = await original<typeof import('react')>();
    const slot = () => runner.slots[runner.index++] ??= {};
    const changed = (a?: unknown[], b?: unknown[]) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    const useState = (initial: any) => {
        const s = slot();
        if (!('value' in s)) s.value = typeof initial === 'function' ? initial() : initial;
        return [s.value, (next: any) => {
            const value = typeof next === 'function' ? next(s.value) : next;
            if (!Object.is(value, s.value)) { s.value = value; runner.dirty = true; }
        }];
    };
    const useRef = (value: unknown) => { const s = slot(); return s.value ??= { current: value }; };
    const useEffect = (effect: () => void, deps?: unknown[]) => {
        const s = slot();
        if (changed(s.deps, deps)) {
            s.deps = deps;
            runner.effects.push(() => { s.cleanup?.(); s.cleanup = effect(); });
        }
    };
    const useMemo = (fn: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (changed(s.deps, deps)) { s.deps = deps; s.value = fn(); }
        return s.value;
    };
    return { ...actual, useState, useRef, useEffect, useMemo, default: { ...actual, useState, useRef, useEffect, useMemo } };
});
const finance = vi.hoisted(() => ({
    debts: [] as Debt[], transactions: [] as Transaction[], accounts: [] as any[], bnplRefundReady: true,
    debtStrategy: 'avalanche',
    listener: undefined as undefined | ((plans: BNPLPlan[] | null, ready: boolean, failed?: boolean) => void),
    subscribeToBNPLPlans: (_id: string, callback: (plans: BNPLPlan[] | null, ready: boolean, failed?: boolean) => void) => {
        finance.listener = callback;
        return () => { finance.listener = undefined; };
    },
    deleteDebt: vi.fn(async (_id: string) => {}),
    deleteBNPLPlan: vi.fn(async (_debtId: string, _planId: string) => {}),
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('../../config/firebase', () => ({ db: {}, auth: {} }));
vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings: {}, loading: false }) }));
import DebtCalculator from '../../pages/DebtCalculator';
import BNPLProviderCard from '../../components/BNPLProviderCard';
import DebtCard from '../../components/DebtCard';
import ConfirmModal from '../../components/modals/ConfirmModal';

type Element = { type: unknown; props: Record<string, any> };
function* walk(node: any): Generator<Element> {
    if (Array.isArray(node)) { for (const item of node) yield* walk(item); }
    else if (node && typeof node === 'object' && node.props) { yield node; yield* walk(node.props.children); }
}
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('')
    : node?.props ? text(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const provider: Debt = { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 120, rate: 0, minPayment: 0, bnplPlans: [] };
const plan = (paid = false): BNPLPlan => ({ id: 'phones', debtId: provider.id, userId: 'qa', merchant: 'QA Headphones', status: 'active',
    frequency: 'monthly', startDate: '2026-10-01', totalAmount: 120, remainingBalance: paid ? 80 : 120,
    installments: ['h1', 'h2', 'h3'].map((id, i) => ({ id, amount: 40, dueDate: '2026-10-01', status: paid && i === 0 ? 'paid' : 'pending' })) });
const payment: Transaction = { id: 'seed-h1', type: 'expense', amount: 40, date: '2026-10-01', category: 'Debt',
    description: 'QA payment', linkedDebtId: 'klarna', linkedPlanId: 'phones', linkedInstallmentId: 'h1', sourceAccountId: 'checking' };
function mount() {
    let tree: unknown;
    let modal: any;
    let props: any;
    const render = () => {
        for (let pass = 0; pass < 30; pass++) {
            runner.index = 0; runner.dirty = false;
            tree = DebtCalculator({});
            props = [...walk(tree)].find(el => el.type === ConfirmModal)!.props;
            modal = ConfirmModal(props);
            runner.effects.splice(0).forEach(effect => effect());
            if (!runner.dirty) return;
        }
        throw new Error('Delete dialog did not settle');
    };
    render();
    const button = (name: string) => [...walk(modal.props.footer)].find(el => el.type === 'button' && text(el) === name)!;
    return {
        render, message: () => props.message as string, open: () => props.isOpen,
        disabled: () => button(props.confirmText).props.disabled,
        snapshot(plans: BNPLPlan[], ready = true) { finance.listener?.(plans, ready); render(); },
        fail() { finance.listener!(null, false, true); render(); },
        async select(kind: 'plan' | 'provider' | 'debt', id = provider.id, selectedPlan = plan()) {
            const card = [...walk(tree)].find(el => el.type === (kind === 'debt' ? DebtCard : BNPLProviderCard) && el.props.debt.id === id)!;
            if (kind === 'plan') card.props.onDeletePlan(selectedPlan.id, selectedPlan);
            else card.props.onDelete([selectedPlan]);
            render();
        },
        async confirm() { await button(props.confirmText).props.onClick(); render(); },
        cancel() { button('Cancel').props.onClick(); render(); },
    };
}
beforeEach(() => {
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
    runner.slots = []; runner.effects = []; runner.index = 0;
    finance.debts = [provider]; finance.transactions = []; finance.accounts = [];
    finance.bnplRefundReady = true; finance.listener = undefined;
    finance.deleteDebt.mockClear(); finance.deleteBNPLPlan.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('D1 delete questions follow live snapshots', () => {
    it.each(['plan', 'provider'] as const)('shows and enables the %s delete question with a confirmed missing named payment', async kind => {
        finance.debts = [missingPaymentProvider];
        const page = mount();
        await page.select(kind, 'p', missingPaymentPlan);
        page.snapshot([structuredClone(missingPaymentPlan)]);
        expect(page.disabled()).toBe(false);
        expect(page.message()).toContain('Boots');
        expect(page.message()).toContain('No payment is removed.');
        page.cancel();
        expect(page.open()).toBe(false);
        expect(finance.deleteDebt).not.toHaveBeenCalled();
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
    });

    it('enables provider deletion with embedded plans only and a confirmed missing named payment', async () => {
        finance.debts = [{ ...missingPaymentProvider, bnplPlans: [structuredClone(missingPaymentPlan)] }];
        const page = mount();
        await page.select('provider', 'p', missingPaymentPlan);
        page.snapshot([]);
        expect(page.disabled()).toBe(false);
        expect(page.message()).toContain('Boots');
        expect(page.message()).toContain('No payment is removed.');
        page.cancel();
        expect(page.open()).toBe(false);
        expect(finance.deleteDebt).not.toHaveBeenCalled();
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
    });

    it('updates an open plan question from cached $120 to server $80 and the late payment count', async () => {
        const page = mount();
        await page.select('plan');
        finance.transactions = [payment];
        page.snapshot([plan(true)]);
        expect(page.message()).toContain('including $80.00 still owed');
        expect(page.message()).toContain('3 installments');
        expect(page.message()).toContain('1 payment stays in your history');
        // A later schedule snapshot changes the row count too; use its stored
        // balance, with no second calculation of money in the preview.
        const edited = plan(true);
        edited.installments = edited.installments.slice(0, 2);
        edited.totalAmount = 80; edited.remainingBalance = 40;
        finance.transactions = [payment, { ...payment, id: 'refund', type: 'income' },
            { ...payment, id: 'other-plan', linkedPlanId: 'sofa' }, { ...payment, id: 'other-provider', linkedDebtId: 'other' }];
        page.snapshot([edited]);
        expect(page.message()).toContain('2 installments');
        expect(page.message()).toContain('$40.00 still owed');
        expect(page.message()).toContain('1 payment stays in your history');
    });

    it('waits through cache snapshots and finance loading; Cancel never deletes', async () => {
        finance.bnplRefundReady = false;
        const page = mount();
        await page.select('plan');
        page.snapshot([plan()], false);
        expect(page.message()).toContain('Loading');
        expect(page.message()).not.toContain('$120.00');
        expect(page.disabled()).toBe(true);
        await page.confirm(); // Also guard the handler, not only the HTML button.
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
        expect(page.open()).toBe(true);
        page.snapshot([plan(true)]);
        expect(page.disabled()).toBe(true);
        finance.bnplRefundReady = true; page.render();
        expect(page.disabled()).toBe(false);
        page.cancel();
        expect(page.open()).toBe(false);
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
        expect(finance.deleteDebt).not.toHaveBeenCalled();
    });

    it.each(['plan', 'provider'] as const)('counts only existing payments for a %s, even with a missing named row', async kind => {
        const page = mount();
        await page.select(kind);
        const paid = plan(true);
        paid.installments[0].transactionIds = ['seed-h1'];
        page.snapshot([paid]);
        expect(page.disabled()).toBe(false);
        expect(page.message()).toContain('No payment is removed.');
        finance.transactions = [payment]; page.render();
        expect(page.disabled()).toBe(false);
        expect(page.message()).toContain('1 payment stays in your history');
    });

    it.each(['plan', 'provider', 'embedded provider'] as const)('shows a read error for %s, refuses deletion and allows Cancel', async kind => {
        if (kind === 'embedded provider') finance.debts = [{ ...provider, bnplPlans: [plan()] }];
        const page = mount();
        await page.select(kind === 'plan' ? 'plan' : 'provider');
        page.snapshot(kind === 'embedded provider' ? [] : [plan()]);
        expect(page.disabled()).toBe(false);
        page.fail();
        expect(page.message()).toBe('Could not load this plan. Close this and try again.');
        expect(page.disabled()).toBe(true);
        await page.confirm();
        expect(finance.deleteDebt).not.toHaveBeenCalled();
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
        page.cancel();
        expect(page.open()).toBe(false);
    });

    it('refreshes provider plan names and payment count, including history and embedded plans once', async () => {
        finance.debts = [{ ...provider, bnplPlans: [plan(), { ...plan(), id: 'legacy', merchant: 'QA Legacy' }] }];
        const page = mount();
        await page.select('provider');
        expect(page.disabled()).toBe(true);
        finance.transactions = [payment, { ...payment, id: 'old-payment', linkedPlanId: 'sofa' },
            { ...payment, id: 'refund', type: 'income' }, { ...payment, id: 'other-provider', linkedDebtId: 'other' }];
        page.snapshot([plan(true), { ...plan(), id: 'sofa', merchant: 'QA Sofa', status: 'completed' }]);
        expect(page.message()).toContain('3 plans (QA Headphones, QA Legacy, QA Sofa)');
        expect(page.message()).toContain('2 payments stay in your history');
        page.snapshot([{ ...plan(), id: 'sofa', merchant: 'QA Renamed Sofa', status: 'refunded' }]);
        expect(page.message()).toContain('QA Renamed Sofa');
        await page.confirm();
        expect(finance.deleteDebt).toHaveBeenCalledExactlyOnceWith('klarna');
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
    });

    it.each(['credit_card', 'loan'] as const)('refreshes a %s balance, linked account and transaction count while open', async type => {
        finance.debts = [{ id: 'debt', type, name: 'QA Debt', balance: 500, rate: 6, minPayment: 25 }];
        const page = mount();
        await page.select('debt', 'debt');
        finance.debts = [{ ...finance.debts[0], balance: 530, linkedAccountId: 'mirror' }];
        finance.accounts = [{ id: 'mirror', name: 'QA Linked Account' }];
        finance.transactions = [{ ...payment, linkedDebtId: 'debt' }, { ...payment, id: 'charge', linkedDebtId: undefined, sourceDebtId: 'debt' },
            { ...payment, id: 'both', linkedDebtId: 'debt', sourceDebtId: 'debt' }, payment];
        page.render();
        expect(page.message()).toContain('$530.00 owed');
        expect(page.message()).toContain('QA Linked Account goes too');
        expect(page.message()).toContain('3 transactions stay in your history');
        finance.bnplRefundReady = false; page.render();
        expect(page.disabled()).toBe(true);
        expect(page.message()).toContain('Loading');
        finance.bnplRefundReady = true; page.render();
        await page.confirm();
        expect(finance.deleteDebt).toHaveBeenCalledExactlyOnceWith('debt');
    });

    it('does not delete a plan that disappeared, or reuse the last provider snapshot on reopen', async () => {
        const page = mount();
        await page.select('plan'); page.snapshot([plan(true)]);
        page.snapshot([]);
        expect(page.disabled()).toBe(true);
        await page.confirm();
        expect(finance.deleteBNPLPlan).not.toHaveBeenCalled();
        page.cancel();
        await page.select('plan');
        expect(page.disabled()).toBe(true);
        page.snapshot([plan(true)]);
        await page.confirm();
        expect(finance.deleteBNPLPlan).toHaveBeenCalledExactlyOnceWith('klarna', 'phones');
    });
});
