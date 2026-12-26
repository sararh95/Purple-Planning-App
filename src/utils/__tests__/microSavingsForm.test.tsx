import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../settingsMapping';

// Runs the real page's hooks and handlers without a DOM, like deleteDialog.test.tsx.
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
        if (changed(s.deps, deps)) { s.deps = deps; runner.effects.push(effect); }
    };
    const useMemo = (fn: () => unknown, deps?: unknown[]) => {
        const s = slot();
        if (changed(s.deps, deps)) { s.deps = deps; s.value = fn(); }
        return s.value;
    };
    const mocked = { useState, useRef, useEffect, useMemo };
    return { ...actual, ...mocked, default: { ...actual, ...mocked } };
});
const finance = vi.hoisted(() => ({ goals: [{ id: 'g1', name: 'Trip' }, { id: 'g2', name: 'House' }], transactions: [] }));
const store = vi.hoisted(() => ({ settings: {} as any, loading: true, updateSettings: vi.fn(async (_value: unknown) => true) }));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
vi.mock('../../hooks/useSettings', () => ({ useSettings: () => store }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
import MicroSavings from '../../pages/MicroSavings';

type Element = { type: unknown; props: Record<string, any> };
function* walk(node: any): Generator<Element> {
    if (Array.isArray(node)) { for (const item of node) yield* walk(item); }
    else if (node && typeof node === 'object' && node.props) { yield node; yield* walk(node.props.children); }
}
const saved = { isActive: true, maxDaily: 12, buffer: 250, targetGoalId: 'g2' };
let all: Element[];
const render = () => {
    for (let pass = 0; pass < 20; pass++) {
        runner.index = 0; runner.dirty = false;
        all = [...walk((MicroSavings as (props: object) => React.ReactNode)({}))];
        runner.effects.splice(0).forEach(effect => effect());
        if (!runner.dirty) return;
    }
    throw new Error('The page did not settle');
};
const answer = (microSavings: unknown) => { store.settings = { ...DEFAULT_SETTINGS, microSavings }; store.loading = false; render(); };
const find = (test: (el: Element) => boolean) => all.find(test)!;
const toggle = () => find(el => el.props.role === 'switch');
const slider = () => find(el => el.props.type === 'range');
const buffer = () => find(el => el.type === 'input' && el.props.type !== 'range');
const goal = () => find(el => el.type === 'select');
const button = (name: string) => find(el => el.type === 'button' && [el.props.children].flat().join('').trim() === name);
const form = () => ({ isActive: toggle().props['aria-checked'], maxDaily: slider().props.value, buffer: buffer().props.value, targetGoalId: goal().props.value });
/** Every control of the form is inside the one fieldset. */
const locked = () => {
    const inside = [...walk(find(el => el.type === 'fieldset'))];
    expect([toggle(), slider(), buffer(), goal(), button('Reset to Default'), button('Save Settings')].every(el => inside.includes(el))).toBe(true);
    return find(el => el.type === 'fieldset').props.disabled;
};
const save = async () => { await button('Save Settings').props.onClick(); render(); };

beforeEach(() => {
    runner.slots = []; runner.effects = []; store.updateSettings.mockClear();
    store.settings = DEFAULT_SETTINGS; store.loading = true;
    render();
});

describe('the Micro Savings form follows the saved settings (BL-O250)', () => {
    it('cannot be changed or saved before the settings are loaded', () => {
        expect(locked()).toBe(true);
        answer(saved);
        expect(locked()).toBe(false);
    });
    it('shows the saved values when they arrive, and Save keeps them', async () => {
        answer(saved);
        expect(form()).toEqual(saved);
        await save();
        expect(store.updateSettings).toHaveBeenCalledExactlyOnceWith({ microSavings: saved });
    });
    it('counts a deleted goal as not chosen, and does not show or save another goal (BL-O170)', async () => {
        answer({ ...saved, targetGoalId: 'deleted' });
        expect(goal().props.value).toBe('');
        await save();
        expect(store.updateSettings).toHaveBeenCalledExactlyOnceWith({ microSavings: { ...saved, targetGoalId: '' } });
    });
    it('shows the saved values when an empty answer from this device comes first', () => {
        answer(DEFAULT_SETTINGS.microSavings);
        answer(saved);
        expect(form()).toEqual(saved);
    });
    it('keeps what the user changed when settings arrive again, for example after a failed save', async () => {
        answer(saved);
        slider().props.onChange({ target: { value: '20' } }); render();
        store.updateSettings.mockResolvedValueOnce(false);
        await save();
        answer({ ...saved });
        expect(form()).toEqual({ ...saved, maxDaily: 20 });
    });
    it.each([
        ['the switch', () => toggle().props.onClick(), { isActive: false }],
        ['the buffer', () => buffer().props.onChange({ target: { value: '90' } }), { buffer: '90' }],
        ['the goal', () => goal().props.onChange({ target: { value: 'g1' } }), { targetGoalId: 'g1' }],
        ['Reset to Default', () => button('Reset to Default').props.onClick(), { isActive: false, maxDaily: 5, buffer: 100 }],
    ])('counts %s as a change', (_name, change, expected) => {
        answer(saved);
        change(); render();
        answer({ ...saved });
        expect(form()).toEqual({ ...saved, ...expected });
    });
});
