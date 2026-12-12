import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BNPLPlan, Debt, Transaction } from '../../types';
import { missingPaymentPlan, missingPaymentProvider } from './missingBNPLPayment.fixture';

// Same hook-runner approach as addExpenseSave.test.tsx: real component and
// click handlers, external snapshots delivered after the dialog opens. No DOM
// package is installed. The coordinator runs the real-browser specs separately.
const runner = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[], dirty: false }));
vi.mock('react', async original => {
    const actual = await original<typeof import('react')>();
    const slot = () => runner.slots[runner.index++] ??= {};
    const changed = (a?: unknown[], b?: unknown[]) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    const useState = (initial: unknown) => {
        const s = slot();
        if (!('value' in s)) s.value = typeof initial === 'function' ? (initial as () => unknown)() : initial;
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
    return { ...actual, useState, useRef, useEffect, default: { ...actual, useState, useRef, useEffect } };
});
const finance = vi.hoisted(() => ({
    transactions: [] as Transaction[], accounts: [] as any[], debts: [] as Debt[], bnplRefundReady: true,
    listener: undefined as undefined | ((plans: BNPLPlan[] | null, ready: boolean, failed?: boolean) => void),
    subscribeToBNPLPlans: (_id: string, callback: (plans: BNPLPlan[] | null, ready: boolean, failed?: boolean) => void) => {
        finance.listener = callback;
        return () => { finance.listener = undefined; };
    },
    refundBNPLPlan: vi.fn(async (..._args: any[]) => ({ ok: true })),
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
import BNPLProviderCard from '../../components/BNPLProviderCard';

type Element = { type: unknown; props: Record<string, any> };
function* walk(node: any): Generator<Element> {
    if (Array.isArray(node)) { for (const item of node) yield* walk(item); }
    else if (node && typeof node === 'object' && node.props) { yield node; yield* walk(node.props.children); }
}
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('')
    : node?.props ? text(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const debt: Debt = { id: 'afterpay', name: 'QA Afterpay', type: 'bnpl', balance: 100, minPayment: 0, rate: 0 };
function plan(paid = false): BNPLPlan {
    return { id: 'boots', debtId: debt.id, userId: 'qa', merchant: 'QA Boots', frequency: 'monthly', startDate: '2026-10-20',
        status: 'active', totalAmount: 100, remainingBalance: paid ? 50 : 100,
        installments: ['b1', 'b2', 'b3', 'b4'].map((id, i) => ({ id, amount: 25, dueDate: ['2026-10-20', '2026-11-01', '2026-11-30', '2026-12-25'][i],
            status: paid && i < 2 ? 'paid' : 'pending', ...(paid && i < 2 ? { transactionIds: [`seed-${id}`] } : {}) })) };
}
const payments: Transaction[] = ['checking', 'savings'].map((sourceAccountId, i) => ({ id: `seed-b${i + 1}`, amount: 25, type: 'expense',
    date: i ? '2026-11-01' : '2026-10-20', category: 'Debt', description: 'QA payment', linkedDebtId: debt.id,
    linkedPlanId: 'boots', linkedInstallmentId: `b${i + 1}`, sourceAccountId }));
function mount(provider = debt) {
    let tree: unknown;
    const render = () => {
        for (let pass = 0; pass < 30; pass++) {
            runner.index = 0; runner.dirty = false;
            tree = BNPLProviderCard({ debt: provider });
            runner.effects.splice(0).forEach(effect => effect());
            if (!runner.dirty) return;
        }
        throw new Error('Card did not settle');
    };
    render();
    const button = (name: string) => [...walk(tree)].find(el => el.type === 'button' && (el.props['aria-label'] === name || text(el) === name))!;
    return {
        render, button, text: () => text(tree),
        picker: () => [...walk(tree)].find(el => el.type === 'select' && el.props['aria-label'] === 'Unrecorded payments go back to'),
        snapshot(value: BNPLPlan, ready = true) { finance.listener!([value], ready); render(); },
        fail() { finance.listener!(null, false, true); render(); },
        async click(name: string) { await button(name).props.onClick({ stopPropagation() {} }); render(); },
        async open(value = plan()) {
            finance.listener!([value], true); render();
            await button(`Plan actions for ${value.merchant}`).props.onClick({ stopPropagation() {} }); render();
            await button('Refund').props.onClick({ stopPropagation() {} }); render();
        },
    };
}
beforeEach(() => {
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
    runner.slots = []; runner.effects = []; runner.index = 0;
    finance.transactions = []; finance.bnplRefundReady = true;
    finance.accounts = [{ id: 'checking', name: 'QA Checking', type: 'checking', balance: 1975 }, { id: 'savings', name: 'QA Savings', type: 'savings', balance: 475 }];
    finance.debts = [debt, { id: 'visa', name: 'QA Visa', type: 'credit_card', balance: 525, rate: 0, minPayment: 25 }];
    finance.refundBNPLPlan.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('B6 refund dialog follows live finance snapshots', () => {
    it('keeps the last plan, active count and overdue warning after a failed read', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 10, 4, 12));
        try {
            const card = mount();
            const overduePlan = { ...plan(), installments: [{ id: 'late', amount: 25, dueDate: '2026-11-01', status: 'pending' as const }] };
            card.snapshot(overduePlan);
            expect(card.text()).toContain('QA Boots');
            expect(card.text()).toContain('1 overdue');
            card.fail();
            expect(card.text()).toContain('QA Boots');
            expect(card.text()).toContain('1 Active Plan');
            expect(card.text()).toContain('1 overdue');
            expect(card.text()).toContain('Could not load the latest plans. These may be out of date.');
            expect(card.text()).not.toContain('No active plans');
            card.snapshot(overduePlan);
            expect(card.text()).not.toContain('Could not load the latest plans');
        } finally { vi.useRealTimers(); }
    });

    it('shows a failed first read without claiming there are no active plans', () => {
        const card = mount();
        card.fail();
        expect(card.text()).toContain('Could not load the latest plans. These may be out of date.');
        expect(card.text()).not.toContain('No active plans');
        expect(card.text()).not.toContain('0 Active Plans');
        card.snapshot(plan());
        expect(card.text()).toContain('QA Boots');
        expect(card.text()).not.toContain('Could not load the latest plans');
    });

    it('explains the exact missing named payment, disables Refund, hides the picker and allows Cancel', async () => {
        finance.debts = [missingPaymentProvider];
        const card = mount(missingPaymentProvider);
        await card.open(structuredClone(missingPaymentPlan));
        expect(card.text()).toContain("A payment on this plan has no record, so this refund can't run yet. It could give money back twice. If you just deleted a payment, close this and try again in a minute. If this stays, nothing is wrong with your balances, and this plan needs a repair.");
        expect(card.picker()).toBeUndefined();
        expect(card.button('Refund').props.disabled).toBe(true);
        await card.click('Refund');
        expect(finance.refundBNPLPlan).not.toHaveBeenCalled();
        expect(card.button('Cancel').props.disabled).toBe(false);
        await card.click('Cancel');
        expect(card.text()).not.toContain('Refund Plan');
    });

    it('refreshes a cached unpaid plan after opening, including last month\'s payment', async () => {
        const card = mount();
        await card.open();
        finance.transactions = payments;
        card.snapshot(plan(true));
        expect(card.text()).toContain('$25.00 back to QA Checking');
        expect(card.text()).toContain('$25.00 back to QA Savings');
        expect(card.text()).toContain('$50.00');
        expect(card.text()).toContain('2 unpaid installments');
        expect(card.text()).toContain('($50.00) will be cancelled');
        await card.click('Refund');
        expect(finance.refundBNPLPlan.mock.calls[0][3].expected).toBe('account:checking=2500,account:savings=2500|unrecorded=');
        expect(card.text()).not.toContain('Refund Plan');
    });

    it('waits for recorded payment rows, then updates their sources while open', async () => {
        const card = mount();
        await card.open(plan(true));
        expect(card.button('Refund').props.disabled).toBe(true);
        expect(card.text()).toContain("A payment on this plan has no record, so this refund can't run yet.");
        finance.transactions = payments;
        card.render();
        expect(card.text()).toContain('$25.00 back to QA Savings');
        finance.transactions = [payments[0], { ...payments[1], sourceAccountId: undefined, sourceDebtId: 'visa' }];
        card.render();
        expect(card.text()).toContain('$25.00 back to QA Visa, lowering what it owes');
        expect(card.text()).not.toContain('$25.00 back to QA Savings');
    });

    it('does not offer a cached zero refund until server snapshots arrive', async () => {
        finance.bnplRefundReady = false;
        const card = mount();
        await card.open();
        card.snapshot(plan(), false);
        expect(card.button('Refund').props.disabled).toBe(true);
        expect(card.text()).toContain('Loading the latest plan and payments. This needs a connection.');
        expect(card.text()).not.toContain('You have not paid anything yet');
        finance.transactions = payments; finance.bnplRefundReady = true;
        card.snapshot(plan(true));
        expect(card.button('Refund').props.disabled).toBe(false);
        expect(card.text()).toContain('$25.00 back to QA Checking');
    });

    it('allows Cancel while reads are unconfirmed', async () => {
        finance.bnplRefundReady = false;
        const card = mount();
        await card.open();
        expect(card.button('Refund').props.disabled).toBe(true);
        expect(card.button('Cancel').props.disabled).toBe(false);
        await card.click('Cancel');
        expect(card.text()).not.toContain('Refund Plan');
        expect(finance.refundBNPLPlan).not.toHaveBeenCalled();
    });

    it('shows a read error, refuses Refund and allows Cancel', async () => {
        const card = mount();
        await card.open();
        card.fail();
        expect(card.text()).toContain('Could not load this plan. Close this and try again.');
        expect(card.button('Refund').props.disabled).toBe(true);
        expect(card.picker()).toBeUndefined();
        await card.click('Refund');
        expect(finance.refundBNPLPlan).not.toHaveBeenCalled();
        expect(card.button('Cancel').props.disabled).toBe(false);
        await card.click('Cancel');
        expect(card.text()).not.toContain('Refund Plan');
    });

    it('closes quietly when another tab refunds the selected plan', async () => {
        finance.transactions = payments;
        const card = mount();
        await card.open(plan(true));
        card.snapshot({ ...plan(true), status: 'refunded', remainingBalance: 0 });
        expect(card.text()).not.toContain('Refund Plan');
        expect(finance.refundBNPLPlan).not.toHaveBeenCalled();
    });

    it.each(['', 'account:checking'])('keeps the unrecorded picker and Refund working with no named row, picked %s', async pick => {
        const historical = plan(true);
        historical.installments.forEach(row => { delete row.transactionIds; });
        const card = mount();
        await card.open(historical);
        expect(card.button('Refund').props.disabled).toBe(false);
        expect(card.text()).toContain('marked paid, with no payment record');
        expect(card.text()).toContain('No money came back');
        expect(card.picker()).toBeDefined();
        card.picker()!.props.onChange({ target: { value: pick } }); card.render();
        await card.click('Refund');
        expect(finance.refundBNPLPlan).toHaveBeenCalledOnce();
        expect(finance.refundBNPLPlan.mock.calls[0][3].unrecordedTo).toEqual(pick ? { kind: 'account', id: 'checking' } : null);
        expect(card.text()).not.toContain('Refund Plan');
    });
});
