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
    value?: string;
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

    function value(field: string) {
        return [...walk(render())].find(el => el.type === field || el.props.placeholder === field)?.props.value;
    }

    return { button, click, change, value, text: () => text(render()), finish: () => click('Go to Dashboard') };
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

function atAccounts() {
    const page = mount();
    page.change('Alex', 'e.g. Alex');
    page.click('Next Step');
    return page;
}

function addItem(page: ReturnType<typeof mount>, item: { name: string; balance?: string; card?: boolean; apr?: string; limit?: string }) {
    page.change(item.card ? 'credit_card' : 'checking', 'select');
    page.change(item.name, 'e.g. Chase Sapphire');
    page.change(item.balance ?? '10', '0.00');
    if (item.apr !== undefined) page.change(item.apr, 'e.g. 24.99');
    if (item.limit !== undefined) page.change(item.limit, 'e.g. 10000');
    page.click('Add Account');
    vi.setSystemTime(Date.now() + 1);
}

function lastStep(page: ReturnType<typeof mount>, count: number) {
    page.click(count ? `Continue (${count} Accounts)` : 'Continue');
    page.click('Plan a Trip');
    page.click('Set Goal & Continue');
}

function expectNoCorrection(page: ReturnType<typeof mount>, label: string) {
    for (const field of ['name', 'balance', 'interest rate', 'credit limit']) {
        expect(page.value(`Corrected ${field} for ${label}`)).toBeUndefined();
    }
}

const longName = 'A'.repeat(60);
const longNameReason = 'The name can be at most 50 letters.';
const rateRangeReason = 'The interest rate must be between 0 and 100.';

describe('correcting a failed onboarding item', () => {
    it('R1 and R6 show and prefill an invalid name, then resend the correction with the original ID', async () => {
        finance.addAccount.mockResolvedValueOnce(false);
        const page = atAccounts();
        addItem(page, { name: longName });
        lastStep(page, 1);

        await page.finish();
        const field = `Corrected name for ${longName}`;
        expect.soft(page.text()).toContain(`We could not save ${longName}. ${longNameReason} Your other items were saved. Press Go to Dashboard to try again.`);
        expect(page.value(field)).toBe(longName);
        expect(finance.completeOnboarding).not.toHaveBeenCalled();

        page.change('Checking', field);
        expect(page.value(field)).toBe('Checking');
        await page.finish();

        const [[original], [corrected]] = finance.addAccount.mock.calls;
        expect(corrected).toEqual({ ...original, name: 'Checking' });
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });

    it('R2 gives a valid card with a failed write the existing retry sentence and no edit box', async () => {
        finance.addDebt.mockResolvedValueOnce(false);
        const page = atAccounts();
        addItem(page, { name: 'Visa', card: true });
        lastStep(page, 1);

        await page.finish();

        expect(page.text()).toContain('We could not save Visa. Your other items were saved. Press Go to Dashboard to try again.');
        expectNoCorrection(page, 'Visa');
    });

    it('R4 resends corrected and previously saved items with stable IDs across three presses', async () => {
        finance.addAccount.mockResolvedValueOnce(false);
        finance.completeOnboarding.mockRejectedValueOnce(new Error('Setup status write failed'));
        const page = atAccounts();
        addItem(page, { name: longName });
        addItem(page, { name: 'Visa', card: true });
        lastStep(page, 2);

        await page.finish();
        expect.soft(page.text()).toContain(longNameReason);
        expect(finance.completeOnboarding).not.toHaveBeenCalled();
        const field = `Corrected name for ${longName}`;
        expect(page.value(field)).toBe(longName);
        page.change('Checking', field);

        await page.finish();
        expect(page.text()).toContain('We could not finish setup. Press Go to Dashboard to try again.');
        expectNoCorrection(page, longName);
        expect(writes.navigate).not.toHaveBeenCalled();
        await page.finish();

        for (const calls of [finance.addAccount.mock.calls, finance.addDebt.mock.calls, finance.addGoal.mock.calls]) {
            expect(calls).toHaveLength(3);
            expect(new Set(calls.map(([item]) => item.id)).size).toBe(1);
        }
        expect(finance.addAccount.mock.calls.map(([item]) => item.name)).toEqual([longName, 'Checking', 'Checking']);
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(2);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });

    it('R5 prefills the invalid APR and writes the corrected rate to the same card', async () => {
        finance.addDebt.mockResolvedValueOnce(false);
        const page = atAccounts();
        addItem(page, { name: 'Visa', card: true, apr: '150' });
        lastStep(page, 1);

        await page.finish();
        const field = 'Corrected interest rate for Visa';
        expect.soft(page.text()).toContain(rateRangeReason);
        expect(page.value(field)).toBe('150');
        page.change('20', field);
        await page.finish();

        const [[original], [corrected]] = finance.addDebt.mock.calls;
        expect(corrected).toEqual({ ...original, rate: 20 });
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
    });

    it('R7 preserves form order across kinds, distinguishes duplicate labels and names five failures in full', async () => {
        finance.addAccount.mockResolvedValue(false);
        finance.addDebt.mockResolvedValue(false);
        finance.addGoal.mockResolvedValue(false);
        const page = atAccounts();
        addItem(page, { name: longName, card: true, apr: '150' });
        addItem(page, { name: 'Savings' });
        addItem(page, { name: longName });
        addItem(page, { name: 'Other', card: true });
        lastStep(page, 4);

        await page.finish();

        expect.soft(page.text()).toContain(
            `We could not save ${longName} (1 of 2), Savings, ${longName} (2 of 2), Other and Dream Vacation. ` +
            `${longName} (1 of 2): ${rateRangeReason} ${longName} (2 of 2): ${longNameReason} Press Go to Dashboard to try again.`
        );
        expect.soft(page.value(`Corrected interest rate for ${longName} (1 of 2)`)).toBe('150');
        expect(page.value(`Corrected name for ${longName} (2 of 2)`)).toBe(longName);
        expectNoCorrection(page, 'Other');
    });

    it('R8 names a failed goal without offering an edit', async () => {
        finance.addGoal.mockResolvedValueOnce(false);
        const page = atAccounts();
        lastStep(page, 0);

        await page.finish();

        expect(page.text()).toContain('We could not save Dream Vacation. Press Go to Dashboard to try again.');
        expectNoCorrection(page, 'Dream Vacation');
    });

    it('R10 corrects identical names independently and keeps both IDs across retries', async () => {
        finance.addAccount.mockImplementation(async account => account.name.length <= 50);
        const page = atAccounts();
        addItem(page, { name: longName });
        addItem(page, { name: longName });
        lastStep(page, 2);

        await page.finish();
        const first = `Corrected name for ${longName} (1 of 2)`;
        const second = `Corrected name for ${longName} (2 of 2)`;
        expect.soft(page.text()).toContain(`We could not save ${longName} (1 of 2) and ${longName} (2 of 2).`);
        expect.soft(page.value(first)).toBe(longName);
        expect(page.value(second)).toBe(longName);
        const [[one], [two]] = finance.addAccount.mock.calls;
        expect(one.id).not.toBe(two.id);

        page.change('Savings Two', second);
        await page.finish();
        expect(finance.addAccount.mock.calls.slice(2)).toEqual([[one], [{ ...two, name: 'Savings Two' }]]);
        expect(page.value(first)).toBeUndefined();
        expect(page.value(second)).toBeUndefined();
        const remaining = `Corrected name for ${longName}`;
        expect(page.value(remaining)).toBe(longName);
        expect(finance.completeOnboarding).not.toHaveBeenCalled();

        page.change('Checking One', remaining);
        await page.finish();
        expect(finance.addAccount.mock.calls.slice(4)).toEqual([
            [{ ...one, name: 'Checking One' }], [{ ...two, name: 'Savings Two' }],
        ]);
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(writes.navigate.mock.calls).toEqual([['/dashboard']]);
    });

    it.each(['card', 'account'])('R11 keeps an empty %s balance invalid until a number is entered', async kind => {
        const writer = kind === 'card' ? finance.addDebt : finance.addAccount;
        writer.mockImplementation(async item => Number.isFinite(item.balance));
        const page = atAccounts();
        addItem(page, { name: 'Item', card: kind === 'card', balance: 'abc' });
        lastStep(page, 1);

        await page.finish();
        const field = 'Corrected balance for Item';
        const message = 'The balance must be a number.';
        expect.soft(page.text()).toContain(message);
        expect(page.value(field)).toBe('');
        const [[original]] = writer.mock.calls;
        expect(original.balance).toBeNaN();

        page.change('', field);
        await page.finish();
        expect(writer.mock.calls[1][0]).toEqual(original);
        expect(page.text()).toContain(message);
        expect(page.value(field)).toBe('');
        expect(finance.completeOnboarding).not.toHaveBeenCalled();

        page.change('200', field);
        await page.finish();
        expect(writer.mock.calls[2][0]).toMatchObject({ id: original.id, balance: 200 });
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
    });

    it.each([
        { field: 'interest rate', input: { apr: 'abc' }, property: 'rate', cleared: 0 },
        { field: 'credit limit', input: { limit: 'abc' }, property: 'creditLimit', cleared: undefined },
    ] as const)('R11 retries an invalid card $field and accepts it cleared', async ({ field, input, property, cleared }) => {
        finance.addDebt.mockImplementation(async card => !Number.isNaN(card[property]));
        const page = atAccounts();
        addItem(page, { name: 'Visa', card: true, ...input });
        lastStep(page, 1);

        await page.finish();
        const placeholder = `Corrected ${field} for Visa`;
        const message = `The ${field} must be a number.`;
        expect.soft(page.text()).toContain(message);
        expect(page.value(placeholder)).toBe('');
        const [[original]] = finance.addDebt.mock.calls;

        page.change('abc', placeholder);
        await page.finish();
        expect(finance.addDebt.mock.calls[1][0]).toMatchObject({ id: original.id, [property]: NaN });
        expect(page.text()).toContain(message);
        expect(finance.completeOnboarding).not.toHaveBeenCalled();

        page.change('', placeholder);
        expect(page.value(placeholder)).toBe('');
        await page.finish();
        expect(finance.addDebt.mock.calls[2][0]).toEqual({ ...original, [property]: cleared });
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
    });

    it('updates the edit box to reflect the latest failed save diagnosis', async () => {
        finance.addDebt.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
        const page = atAccounts();
        addItem(page, { name: 'Visa', card: true, apr: '150' });
        lastStep(page, 1);

        await page.finish();
        const field = 'Corrected interest rate for Visa';
        expect(page.value(field)).toBe('150');
        page.change('20', field);
        await page.finish();

        expect(page.text()).toContain('We could not save Visa. Your other items were saved. Press Go to Dashboard to try again.');
        expectNoCorrection(page, 'Visa');
        expect(finance.completeOnboarding).not.toHaveBeenCalled();
    });

    it('R12 saves a 60-letter card name without a reason or correction', async () => {
        const page = atAccounts();
        addItem(page, { name: longName, card: true });
        lastStep(page, 1);

        await page.finish();

        expect(finance.addDebt.mock.calls).toEqual([[expect.objectContaining({ name: longName })]]);
        expect(page.text()).not.toContain('We could not save');
        expectNoCorrection(page, longName);
        expect(finance.completeOnboarding).toHaveBeenCalledTimes(1);
    });
});

describe('onboarding review regressions', () => {
    function editBrowserBalance(value: string, badInput: boolean) {
        hooks.index = 0;
        const balance = [...walk(Onboarding({}))].find(element => element.props.placeholder === '0.00');
        if (!balance?.props.onChange) throw new Error('Balance input unavailable');

        const input = { value, validity: { badInput } };
        const event = { target: input, currentTarget: input };
        if ('onInput' in balance.props && typeof balance.props.onInput === 'function') {
            balance.props.onInput(event);
        }
        // React can omit onChange when the number input's DOM value stays empty.
        if (value !== balance.props.value) balance.props.onChange(event);
    }

    it.each([
        ['with a name', 'Checking', 'Add a balance for Checking, or clear the boxes.'],
        ['without a name', '', 'Plan a Trip'],
    ])('MF-1 refuses an unfinished balance %s and treats a cleared balance as empty', (_case, name, afterClearing) => {
        const page = atAccounts();
        page.change(name, 'e.g. Chase Sapphire');
        editBrowserBalance('', true);

        page.click('Continue');

        expect.soft(page.text()).toContain('Enter the balance as a number, or clear the boxes.');
        expect(page.text()).toContain('Add your Accounts');

        editBrowserBalance('', false);
        page.click('Continue');

        expect(page.text()).toContain(afterClearing);
        expect(page.text()).not.toContain('Enter the balance as a number, or clear the boxes.');
    });

    it('MF-2 names a failed item by its original name while the correction is empty', async () => {
        finance.addAccount.mockImplementation(async account => account.name.length > 0 && account.name.length <= 50);
        const page = atAccounts();
        addItem(page, { name: longName });
        lastStep(page, 1);

        await page.finish();
        const originalField = `Corrected name for ${longName}`;
        const stillTooLong = 'B'.repeat(51);
        page.change(stillTooLong, originalField);
        await page.finish();
        page.change('', `Corrected name for ${stillTooLong}`);
        await page.finish();

        expect.soft(page.text()).toContain(`We could not save ${longName}. The name cannot be empty.`);
        expect.soft(page.text()).toContain(originalField);
        expect(page.value(originalField)).toBe('');
        expect(finance.addAccount.mock.lastCall?.[0]).toMatchObject({ id: finance.addAccount.mock.calls[0][0].id, name: '' });
        expect(finance.completeOnboarding).not.toHaveBeenCalled();
    });
});
