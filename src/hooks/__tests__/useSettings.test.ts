import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, useSettings } from '../useSettings';

type Snapshot = { exists: () => boolean; data: () => Record<string, unknown> | undefined };
type Slot = { value: unknown } | { deps?: readonly unknown[]; cleanup?: () => void };
const fixture = vi.hoisted(() => ({
    user: { uid: 'settings-fixture' },
    slots: [] as Slot[],
    index: 0,
    effects: [] as (() => void)[],
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    write: vi.fn(),
    toast: vi.fn(),
    dark: false,
}));

// The unit suite runs in Node. Retain hook state and effect lifetimes between
// renders while controlling Firestore snapshots and the document's theme.
vi.mock('react', async original => ({
    ...await original<typeof import('react')>(),
    useState: (initial: unknown) => {
        const slot = (fixture.slots[fixture.index++] ??= { value: initial }) as { value: unknown };
        return [slot.value, (next: unknown) => {
            slot.value = typeof next === 'function' ? next(slot.value) : next;
        }];
    },
    useRef: (initial: unknown) => {
        const slot = (fixture.slots[fixture.index++] ??= { value: { current: initial } }) as { value: unknown };
        return slot.value;
    },
    useEffect: (effect: () => () => void, deps: readonly unknown[]) => {
        const slot = (fixture.slots[fixture.index++] ??= {}) as { deps?: readonly unknown[]; cleanup?: () => void };
        if (slot.deps && slot.deps.length === deps.length && deps.every((dep, index) => Object.is(dep, slot.deps?.[index]))) return;
        slot.deps = deps;
        fixture.effects.push(() => {
            slot.cleanup?.();
            slot.cleanup = effect();
        });
    },
}));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock('../../config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
    doc: (_db: unknown, ...parts: string[]) => parts.join('/'),
    onSnapshot: fixture.subscribe,
    setDoc: fixture.write,
}));
vi.mock('react-hot-toast', () => ({ default: { error: fixture.toast } }));

const path = 'users/settings-fixture/settings/preferences';
const saved = {
    userName: 'Before erase',
    theme: 'light',
    currency: 'GBP',
    emailNotifications: true,
    payoffPlan: { strategy: 'avalanche', extraPayment: 71, oneTimePayment: 13 },
} as const;
const newer = {
    ...saved,
    userName: 'After erase',
    currency: 'USD',
    payoffPlan: { strategy: 'snowball', extraPayment: 36, oneTimePayment: 4 },
} as const;
const mappedSaved = { ...DEFAULT_SETTINGS, ...saved };
const saveError = new Error('Deliberate settings write rejected');
let current: ReturnType<typeof useSettings>;

function Probe() {
    current = useSettings();
    return null;
}

function render() {
    fixture.index = 0;
    renderToStaticMarkup(createElement(Probe));
    fixture.effects.splice(0).forEach(effect => effect());
}

function startReader() {
    render();
    expect(current.loading).toBe(true);
    expect(fixture.subscribe).toHaveBeenCalledExactlyOnceWith(path, expect.any(Function));
    const snapshot = fixture.subscribe.mock.calls[0][1] as (value: Snapshot) => void;
    return (data?: Record<string, unknown>) => {
        snapshot({ exists: () => data !== undefined, data: () => data });
        render();
        expect(fixture.subscribe).toHaveBeenCalledTimes(1);
        expect(fixture.unsubscribe).not.toHaveBeenCalled();
    };
}

function holdWrite() {
    let reject!: (error: Error) => void;
    fixture.write.mockReturnValueOnce(new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; }));
    return () => reject(saveError);
}

function expectRead(settings: typeof current.settings) {
    expect(current.settings).toEqual(settings);
    expect(current.loading).toBe(false);
    expect(fixture.dark).toBe(settings.theme === 'dark');
}

beforeEach(() => {
    fixture.slots = [];
    fixture.effects = [];
    fixture.dark = false;
    fixture.toast.mockClear();
    fixture.unsubscribe.mockClear();
    fixture.subscribe.mockReset().mockReturnValue(fixture.unsubscribe);
    fixture.write.mockReset().mockRejectedValue(new Error('Unexpected background write'));
    vi.stubGlobal('document', {
        documentElement: { classList: { toggle: (name: string, enabled: boolean) => {
            expect(name).toBe('dark');
            fixture.dark = enabled;
        } } },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    fixture.slots.forEach(slot => { if ('cleanup' in slot) slot.cleanup?.(); });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('R4 reads removal without writing and loads a later document on the same subscription', () => {
    const deliver = startReader();
    deliver(saved);
    expectRead(mappedSaved);

    deliver();
    expect(fixture.write, 'missing snapshot must not call setDoc').not.toHaveBeenCalled();
    expectRead(DEFAULT_SETTINGS);
    expect(current.settings.userName).toBeUndefined();
    expect(current.settings.payoffPlan).toBeUndefined();

    deliver(newer);
    expectRead({ ...DEFAULT_SETTINGS, ...newer });
    expect(fixture.write).not.toHaveBeenCalled();
});

it('R5 applies dark defaults without writing on an initially missing document', () => {
    const deliver = startReader();
    expect(fixture.dark).toBe(false);

    deliver();
    expect(fixture.write, 'first missing snapshot must not call setDoc').not.toHaveBeenCalled();
    expectRead(DEFAULT_SETTINGS);
});

it.each([false, true])('R6 preserves reader state after erase and save rejection (new document: %s)', async (recreated) => {
    const deliver = startReader();
    deliver(saved);
    expectRead(mappedSaved);

    const reject = holdWrite();
    const updates = { theme: 'dark', currency: 'EUR' } as const;
    const pending = current.updateSettings(updates);
    render();
    expectRead({ ...mappedSaved, ...updates });

    deliver();
    const newDocument = { ...newer, theme: 'dark' } as const;
    if (recreated) deliver(newDocument);
    const beforeRejection = current.settings;
    const darkBeforeRejection = fixture.dark;

    reject();
    expect(await pending).toBe(false);
    render();
    expect(fixture.toast).toHaveBeenCalledExactlyOnceWith('Failed to save settings.');
    expect(console.error).toHaveBeenCalledWith('[useSettings] Failed to save settings', saveError);
    expect(current.settings, 'save rejection changed settings after erase').toEqual(beforeRejection);
    expect(fixture.dark, 'save rejection changed the theme after erase').toBe(darkBeforeRejection);
    expectRead(recreated ? { ...DEFAULT_SETTINGS, ...newDocument } : DEFAULT_SETTINGS);
    expect(fixture.write).toHaveBeenCalledExactlyOnceWith(path, updates, { merge: true });
});

it('G2 merges only the deliberate theme change and preserves older saved fields', async () => {
    const deliver = startReader();
    deliver(saved);
    expectRead(mappedSaved);
    expect(fixture.write).not.toHaveBeenCalled();

    fixture.write.mockResolvedValueOnce(undefined);
    const updates = { theme: 'dark' } as const;
    const pending = current.updateSettings(updates);
    render();
    expectRead({ ...mappedSaved, ...updates });
    expect(await pending).toBe(true);
    expect(fixture.write).toHaveBeenCalledExactlyOnceWith(path, updates, { merge: true });
    deliver({ ...saved, ...updates });
    expectRead({ ...mappedSaved, ...updates });
    expect(fixture.write).toHaveBeenCalledTimes(1);
});

it('G2 rolls back an ordinary rejected theme save and keeps other loaded values', async () => {
    const deliver = startReader();
    deliver(saved);
    expectRead(mappedSaved);
    expect(fixture.write).not.toHaveBeenCalled();

    const reject = holdWrite();
    const updates = { theme: 'dark' } as const;
    const pending = current.updateSettings(updates);
    render();
    expectRead({ ...mappedSaved, ...updates });
    const revised = { ...saved, userName: 'Another saved name' };
    deliver({ ...revised, ...updates });

    reject();
    expect(await pending).toBe(false);
    render();
    expect(fixture.toast).toHaveBeenCalledExactlyOnceWith('Failed to save settings.');
    expectRead({ ...DEFAULT_SETTINGS, ...revised });
    expect(fixture.write).toHaveBeenCalledExactlyOnceWith(path, updates, { merge: true });
});
