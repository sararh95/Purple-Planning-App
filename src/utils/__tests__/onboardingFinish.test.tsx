import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, Debt, Goal } from '../../types';
import Onboarding from '../../pages/Onboarding';

// Run the real page and its event handlers with persistent hook slots, as in addExpenseSave.test.tsx.
const hooks = vi.hoisted(() => ({ slots: [] as { value: unknown }[], index: 0 }));
vi.mock('react', async importOriginal => {
    const actual = await importOriginal<typeof import('react')>();
    const useState = <T,>(initial: T | (() => T)) => {
        const index = hooks.index++;
        const slot = hooks.slots[index] ??= { value: typeof initial === 'function' ? (initial as () => T)() : initial };
        const set = (next: T | ((previous: T) => T)) => {
            slot.value = typeof next === 'function' ? (next as (previous: T) => T)(slot.value as T) : next;
        };
        return [slot.value, set];
    };
    return { ...actual, useState, default: { ...actual, useState } };
});

const finance = vi.hoisted(() => ({
    addAccount: vi.fn<(account: Account) => Promise<boolean>>(),
    addDebt: vi.fn<(debt: Debt) => Promise<boolean>>(),
    addGoal: vi.fn<(goal: Goal) => Promise<boolean>>(),
    completeOnboarding: vi.fn<() => Promise<void>>(),
}));
const writes = vi.hoisted(() => ({
    setDoc: vi.fn<() => Promise<void>>(),
    updateProfile: vi.fn<() => Promise<void>>(),
    navigate: vi.fn(),
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { uid: 'onboarding-test-user' } }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => writes.navigate }));
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), setDoc: writes.setDoc }));
vi.mock('firebase/auth', () => ({ updateProfile: writes.updateProfile }));
vi.mock('../../config/firebase', () => ({ db: {} }));

type Element = ReactElement<{
    children?: unknown;
    placeholder?: string;
    disabled?: boolean;
    onClick?: () => unknown;
    onChange?: (event: { target: { value: string } }) => void;
}>;

function* walk(node: unknown): Generator<Element> {
    if (Array.isArray(node)) {
        for (const child of node) yield* walk(child);
    } else if (node && typeof node === 'object' && 'props' in node) {
        const element = node as Element;
        yield element;
        yield* walk(element.props.children);
    }
}

function text(node: unknown): string {
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    return node && typeof node === 'object' && 'props' in node ? text((node as Element).props.children) : '';
}

function mount() {
    hooks.slots = [];
    function render() {
        hooks.index = 0;
        return Onboarding({});
    }

    function button(label: string) {
        return [...walk(render())].find(element => element.type === 'button' && text(element).trim() === label);
    }

    function click(label: string) {
        const props = button(label)?.props;
        if (!props?.onClick || props.disabled) throw new Error(`Button unavailable: ${label}`);
        return props.onClick();
    }

    function change(value: string, field: string) {
        const element = [...walk(render())].find(el => el.type === field || el.props.placeholder === field);
        if (!element?.props.onChange) throw new Error(`Field unavailable: ${field}`);
        element.props.onChange({ target: { value } });
    }

    return { button, click, change, text: () => text(render()), finish: () => click('Go to Dashboard') };
}

function reachFinish(withAccounts = true) {
    const page = mount();
    page.change('Alex', 'e.g. Alex');
    page.click('Next Step');
    if (withAccounts) {
        page.change('Checking', 'e.g. Chase Sapphire');
        page.change('10', '0.00');
        page.click('Add Account');
        vi.setSystemTime(Date.now() + 1);
        page.change('credit_card', 'select');
        page.change('Visa', 'e.g. Chase Sapphire');
        page.change('200', '0.00');
        page.click('Add Account');
    }
    page.click(withAccounts ? 'Continue (2 Accounts)' : 'Continue');
    page.click('Plan a Trip');
    page.click('Set Goal & Continue');
    return page;
}

function expectRetry(page: ReturnType<typeof mount>, message: string) {
    expect.soft(page.text()).toContain(message);
    expect.soft(page.text()).toContain("You're all set, Alex!");
    expect.soft(page.button('Go to Dashboard')?.props.disabled).toBe(false);
    expect.soft(writes.navigate).not.toHaveBeenCalled();
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 17, 12));
    writes.setDoc.mockResolvedValue(undefined);
    writes.updateProfile.mockResolvedValue(undefined);
    finance.addAccount.mockResolvedValue(true);
    finance.addDebt.mockResolvedValue(true);
    finance.addGoal.mockResolvedValue(true);
    finance.completeOnboarding.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('finishing onboarding', () => {
    it.each([
        { method: 'addAccount', label: 'Checking' },
        { method: 'addDebt', label: 'Visa' },
        { method: 'addGoal', label: 'Dream Vacation' },
    ] as const)('stays on step 4 and names $label when $method returns false', async ({ method, label }) => {
        finance[method].mockResolvedValueOnce(false);
        const page = reachFinish();

        await page.finish();

        expect.soft(finance.completeOnboarding).not.toHaveBeenCalled();
        expectRetry(page, `We could not save ${label}. Your other items were saved. Press Go to Dashboard to try again.`);
    });

    it('does not claim other items saved when the goal is the only item and it fails', async () => {
        finance.addGoal.mockResolvedValueOnce(false);
        const page = reachFinish(false);

        await page.finish();

        expectRetry(page, 'We could not save Dream Vacation. Press Go to Dashboard to try again.');
        expect.soft(finance.completeOnboarding).not.toHaveBeenCalled();
    });

    it('resends the same account, card and goal IDs on the same mounted page', async () => {
        finance.completeOnboarding.mockRejectedValueOnce(new Error('Setup status write failed'));
        const page = reachFinish();

        await page.finish();
        vi.setSystemTime(Date.now() + 1000);
        await page.finish();

        for (const write of [finance.addAccount, finance.addDebt, finance.addGoal]) {
            expect(write).toHaveBeenCalledTimes(2);
            expect.soft(write.mock.calls[1][0].id).toBe(write.mock.calls[0][0].id);
        }
    });

    it('starts an empty form with a new goal ID after a remount', async () => {
        finance.completeOnboarding.mockRejectedValueOnce(new Error('Setup status write failed'));
        const firstPage = reachFinish();
        await firstPage.finish();
        vi.setSystemTime(Date.now() + 1000);

        const secondPage = reachFinish(false);
        await secondPage.finish();

        expect(finance.addAccount).toHaveBeenCalledTimes(1);
        expect(finance.addDebt).toHaveBeenCalledTimes(1);
        expect(finance.addGoal).toHaveBeenCalledTimes(2);
        expect(finance.addGoal.mock.calls[1][0].id).not.toBe(finance.addGoal.mock.calls[0][0].id);
    });

    it.each(['setDoc', 'updateProfile'] as const)('reports a name save failure when %s throws', async method => {
        writes[method].mockRejectedValueOnce(new Error('Name write failed'));
        const page = reachFinish();

        await page.finish();

        expect.soft(finance.addAccount).not.toHaveBeenCalled();
        expect.soft(finance.addDebt).not.toHaveBeenCalled();
        expect.soft(finance.addGoal).not.toHaveBeenCalled();
        expect.soft(finance.completeOnboarding).not.toHaveBeenCalled();
        expectRetry(page, 'We could not save your name. Press Go to Dashboard to try again.');
    });

    it('reports a completion failure and retries with the same goal before navigating', async () => {
        finance.completeOnboarding.mockRejectedValueOnce(new Error('Setup status write failed'));
        const page = reachFinish();
        await page.finish();
        expectRetry(page, 'We could not finish setup. Press Go to Dashboard to try again.');
        expect.soft(finance.completeOnboarding).toHaveBeenCalledTimes(1);

        vi.setSystemTime(Date.now() + 1000);
        await page.finish();

        expect(finance.addGoal).toHaveBeenCalledTimes(2);
        expect.soft(finance.addGoal.mock.calls[1][0].id).toBe(finance.addGoal.mock.calls[0][0].id);
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(2);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });

    it('completes onboarding and navigates when every write succeeds', async () => {
        const page = reachFinish();

        await page.finish();

        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });

    it('completes and navigates only on the successful second press', async () => {
        finance.addGoal.mockResolvedValueOnce(false);
        const page = reachFinish();
        await page.finish();
        expect(finance.completeOnboarding).not.toHaveBeenCalled();
        expect.soft(writes.navigate).not.toHaveBeenCalled();

        await page.finish();

        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });
});

describe('continuing with a typed account', () => {
    function atAccounts() {
        const page = mount();
        page.change('Alex', 'e.g. Alex');
        page.click('Next Step');
        return page;
    }

    async function saveFromGoals(page: ReturnType<typeof mount>) {
        expect(page.text()).toContain('Plan a Trip');
        page.click('Plan a Trip');
        page.click('Set Goal & Continue');
        await page.finish();
    }

    it('T1 keeps a typed checking account on Continue with the same fields as Add Account', async () => {
        const explicit = atAccounts();
        explicit.change('Checking', 'e.g. Chase Sapphire');
        explicit.change('100', '0.00');
        explicit.click('Add Account');
        explicit.click('Continue (1 Accounts)');
        await saveFromGoals(explicit);
        const expected = { ...finance.addAccount.mock.calls[0][0], id: expect.any(String) };
        finance.addAccount.mockClear();

        const page = atAccounts();
        page.change('  Checking  ', 'e.g. Chase Sapphire');
        page.change('100', '0.00');
        page.click('Continue');
        await saveFromGoals(page);

        expect(finance.addAccount.mock.calls).toEqual([[expected]]);
        expect(expected).toMatchObject({ name: 'Checking', type: 'checking', balance: 100, icon: 'account_balance', color: 'text-blue-400' });
    });

    it.each([
        ['T2', 'Checking', '', 'Add a balance for Checking, or clear the boxes.'],
        ['T3', '  ', '100', 'Add a name for this account, or clear the boxes.'],
        ['T4', 'Checking', 'abc', 'Enter the balance as a number, or clear the boxes.'],
    ])('%s explains why Continue is refused and stays on Accounts', (_case, name, balance, message) => {
        const page = atAccounts();
        page.change(name, 'e.g. Chase Sapphire');
        page.change(balance, '0.00');

        page.click('Continue');

        expect.soft(page.text()).toContain(message);
        expect.soft(page.text()).toContain('Add your Accounts');
        expect(page.button('Continue')).toBeDefined();
        expect(finance.addAccount).not.toHaveBeenCalled();
    });

    it.each([
        ['T5', 'Continue', '', ''],
        ['T6', 'Skip for now', 'Checking', '100'],
    ])('%s advances without adding an account via %s', async (_case, button, name, balance) => {
        const page = atAccounts();
        page.change(name, 'e.g. Chase Sapphire');
        page.change(balance, '0.00');
        page.click(button);
        await saveFromGoals(page);

        expect(finance.addAccount).not.toHaveBeenCalled();
        expect(finance.addDebt).not.toHaveBeenCalled();
    });

    it('T7 passes the same card payload through Continue as through Add Account', async () => {
        function typeCard() {
            const page = atAccounts();
            page.change('credit_card', 'select');
            page.change('Visa', 'e.g. Chase Sapphire');
            page.change('2000', '0.00');
            page.change('20', 'e.g. 24.99');
            page.change('5000', 'e.g. 10000');
            return page;
        }

        const explicit = typeCard();
        explicit.click('Add Account');
        explicit.click('Continue (1 Accounts)');
        await saveFromGoals(explicit);
        const expected = { ...finance.addDebt.mock.calls[0][0], id: expect.any(String) };
        finance.addDebt.mockClear();

        const page = typeCard();
        page.click('Continue');
        await saveFromGoals(page);

        expect(finance.addDebt.mock.calls).toEqual([[expected]]);
        expect(expected).toMatchObject({ balance: 2000, rate: 20, creditLimit: 5000 });
    });

    it.each(['name', 'balance', 'Add Account'])('T8 clears the refusal after changing %s', action => {
        const page = atAccounts();
        page.change('Checking', 'e.g. Chase Sapphire');
        if (action === 'Add Account') {
            page.change('abc', '0.00');
        }
        page.click('Continue');
        const message = action === 'Add Account'
            ? 'Enter the balance as a number, or clear the boxes.'
            : 'Add a balance for Checking, or clear the boxes.';
        expect(page.text()).toContain(message);

        if (action === 'Add Account') {
            page.click('Add Account');
        } else {
            page.change('12', action === 'name' ? 'e.g. Chase Sapphire' : '0.00');
        }
        expect(page.text()).not.toContain(message);
    });
});

describe('retrying existing onboarding writes', () => {
    it('R3 resends both items to their original IDs after a transient card failure', async () => {
        finance.addDebt.mockResolvedValueOnce(false);
        const page = reachFinish();

        await page.finish();
        expect(finance.completeOnboarding).not.toHaveBeenCalled();
        expect(writes.navigate).not.toHaveBeenCalled();
        vi.setSystemTime(Date.now() + 1000);
        await page.finish();

        for (const calls of [finance.addAccount.mock.calls, finance.addDebt.mock.calls]) {
            expect(calls).toHaveLength(2);
            expect(new Set(calls.map(([item]) => item.id)).size).toBe(1);
        }
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });

    it('R9 retains the account and sends it once after the name write is retried', async () => {
        writes.setDoc.mockRejectedValueOnce(new Error('Name write failed'));
        const page = reachFinish();

        await page.finish();
        expectRetry(page, 'We could not save your name. Press Go to Dashboard to try again.');
        expect(finance.addAccount).not.toHaveBeenCalled();
        expect(finance.addDebt).not.toHaveBeenCalled();
        expect(finance.addGoal).not.toHaveBeenCalled();
        expect(finance.completeOnboarding).not.toHaveBeenCalled();

        await page.finish();

        expect(finance.addAccount.mock.calls).toEqual([[expect.objectContaining({ name: 'Checking', balance: 10 })]]);
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });
});
