import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { Firestore } from 'firebase/firestore';
import { createEmulatorAccount, financeEmulator } from './helpers/finance-emulator';

const password = 'synthetic-signin-password-123';
const preferencesPath = 'settings/preferences';
const setupHash = '#/onboarding';
const dashboardHash = '#/dashboard';
const errorBody = 'Could not load your finances. Refresh to try again.';
const waitingBody = 'Waiting for a connection to check your setup.';
const financeReads = [
    'accounts', 'bnpl_plans', 'budgets', 'debts', 'deletedCards', 'goals', 'incomeSources',
    'loanAllocations', 'monthlyClosures', preferencesPath, 'sinkingFunds', 'subscriptions', 'transactions',
];

type RecordData = Record<string, unknown>;
type Account = { id: string; name: string; type: string; balance: number };
type Fixture = { uid: string; email: string; account: Account };
type Preferences = {
    fromCache: boolean;
    hasPendingWrites: boolean;
    exists?: boolean;
    data?: RecordData;
};
type PageEvent =
    | { kind: 'subscribe' | 'cancel' | 'error'; id: number; path: string }
    | { kind: 'snapshot'; id: number; path: string; snapshot: Preferences }
    | { kind: 'dashboard' | 'wizard' | 'navigate' };
type Event = PageEvent & { hash: string };
type QueryReference = { path?: string; _query?: { path: { canonicalString(): string }; collectionGroup?: string } };
type ReadSnapshot = { metadata: Pick<Preferences, 'fromCache' | 'hasPendingWrites'>; exists?(): boolean; data?(): RecordData | undefined };
type Subscribe = (
    ref: QueryReference,
    options: { includeMetadataChanges?: boolean },
    next: (snapshot: ReadSnapshot) => void,
    error: (err: Error) => void,
) => () => void;

declare global {
    interface Window {
        setupTest: {
            events: Event[];
            documentId: string;
            terminalUid?: string;
            holdUid?: string;
            release?: () => void;
            deliverMissing?: (fromCache: boolean) => void;
            bindNetwork: (db: Firestore, disable: (db: Firestore) => Promise<void>, enable: (db: Firestore) => Promise<void>) => void;
            setOnline?: (online: boolean) => Promise<void>;
            subscribe: (realSubscribe: Subscribe, ...args: Parameters<Subscribe>) => ReturnType<Subscribe>;
        };
    }
}

test.use({ serviceWorkers: 'block', locale: 'en-US' });

// Instrument only the provider's SDK listener binding. Other settings readers
// and every real Firestore write keep their normal implementations.
async function observePage(page: Page, terminalUid?: string) {
    await page.route('**/*', route => {
        const { hostname } = new URL(route.request().url());
        return ['localhost', '127.0.0.1'].includes(hostname) ? route.fallback() : route.abort();
    });
    await page.route(/\/src\/context\/FinanceContext\.tsx(?:\?|$)/, async route => {
        const response = await route.fetch({ maxRedirects: 0 });
        const source = await response.text();
        const sdkImport = /import\s*\{([^}]*\bonSnapshot\b[^}]*)\}\s*from\s*(['"])([^'"]*firebase_firestore\.js[^'"]*)\2\s*;?/;
        const sdk = source.match(sdkImport);
        if (!sdk) throw new Error('Could not locate the finance provider Firestore import');
        const wrapped = source.replace(sdkImport, (_, imports: string, quote: string, url: string) => [
            'import {' + imports.replace(/\bonSnapshot\b/, 'onSnapshot as realOnSnapshot') + ', disableNetwork, enableNetwork} from ' + quote + url + quote + ';',
            'const onSnapshot = (...args) => window.setupTest.subscribe(realOnSnapshot, ...args);',
            'window.setupTest.bindNetwork(db, disableNetwork, enableNetwork);',
        ].join('\n'));
        await route.fulfill({ response, body: wrapped });
    });
    await page.addInitScript(({ initialTerminalUid }) => {
        let nextId = 0;
        const events: Event[] = [];
        const mounted = new WeakSet<Element>();
        const marker = 'button,h2';
        const record = (event: PageEvent) => {
            events.push({ ...event, hash: location.hash });
        };
        const markers = (node: Node) => node instanceof Element
            ? [...(node.matches(marker) ? [node] : []), ...node.querySelectorAll(marker)]
            : [];
        new MutationObserver(mutations => {
            for (const mutation of mutations) {
                for (const node of mutation.removedNodes) markers(node).forEach(element => mounted.delete(element));
                for (const node of mutation.addedNodes) {
                    for (const element of markers(node)) {
                        if (mounted.has(element)) continue;
                        const text = element.textContent?.trim();
                        if (element.tagName === 'BUTTON' && text === 'Manage Accounts') record({ kind: 'dashboard' });
                        else if (element.tagName === 'H2' && text === "Let's get to know you") record({ kind: 'wizard' });
                        else continue;
                        mounted.add(element);
                    }
                }
            }
        }).observe(document, { childList: true, subtree: true });
        window.addEventListener('hashchange', () => record({ kind: 'navigate' }));
        window.setupTest = {
            events,
            documentId: crypto.randomUUID(),
            terminalUid: initialTerminalUid,
            bindNetwork(db, disable, enable) {
                this.setOnline = online => online ? enable(db) : disable(db);
            },
            subscribe(realSubscribe, ref, options, next, error) {
                const id = ++nextId;
                const path = ref.path ?? ref._query?.collectionGroup ?? ref._query?.path.canonicalString();
                if (!path) throw new Error('Unknown finance listener reference');
                let active = true;
                record({ kind: 'subscribe', id, path });
                const cancel = () => {
                    active = false;
                    record({ kind: 'cancel', id, path });
                };
                if (path === 'users/' + this.terminalUid + '/settings/preferences') {
                    const delivery = setTimeout(() => {
                        if (!active) return;
                        record({ kind: 'error', id, path });
                        error(new Error('Synthetic terminal preferences read error'));
                    }, 0);
                    return () => {
                        cancel();
                        clearTimeout(delivery);
                    };
                }
                const deliver = (snapshot: ReadSnapshot) => {
                    if (!active) return;
                    record({
                        kind: 'snapshot', id, path,
                        snapshot: {
                            fromCache: snapshot.metadata.fromCache,
                            hasPendingWrites: snapshot.metadata.hasPendingWrites,
                            exists: snapshot.exists?.(),
                            data: snapshot.data?.(),
                        },
                    });
                    next(snapshot);
                };
                let held = false;
                const unsubscribe = realSubscribe(ref, options, snapshot => {
                    if (!active) return;
                    if (path === 'users/' + this.holdUid + '/settings/preferences') {
                        if (held || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
                        held = true;
                        this.release = () => {
                            this.holdUid = undefined;
                            this.release = undefined;
                            deliver(snapshot);
                        };
                        deliver({
                            exists: () => snapshot.exists!(),
                            data: () => snapshot.data!(),
                            metadata: { fromCache: false, hasPendingWrites: true },
                        });
                        return;
                    }
                    if (snapshot.exists?.() && !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) {
                        this.deliverMissing = fromCache => deliver({
                            exists: () => false,
                            data: () => undefined,
                            metadata: { fromCache, hasPendingWrites: false },
                        });
                    }
                    deliver(snapshot);
                }, err => {
                    if (active) record({ kind: 'error', id, path });
                    error(err);
                });
                return () => {
                    cancel();
                    unsubscribe();
                };
            },
        };
    }, { initialTerminalUid: terminalUid });
}

const login = (page: Page) => page.getByRole('heading', { name: 'Welcome Back', exact: true });
const wizard = (page: Page) => page.getByRole('heading', { name: "Let's get to know you", exact: true });
const dashboard = (page: Page) => page.getByRole('button', { name: 'Manage Accounts', exact: true });
const refresh = (page: Page) => page.getByRole('button', { name: 'Refresh', exact: true });
const submit = (page: Page) => page.locator('form button[type="submit"]');
const history = (page: Page) => page.evaluate(() => window.setupTest.events);
const prefsPath = (uid: string) => 'users/' + uid + '/' + preferencesPath;
const pageAuth = (page: Page) => page.evaluate(async () => {
    const modulePath = '/src/config/firebase.ts';
    const { auth } = await import(/* @vite-ignore */ modulePath);
    await auth.authStateReady();
    return auth.currentUser?.uid ?? null;
});

function preferencesFor(events: Event[], uid: string) {
    return events.filter((event): event is Extract<Event, { kind: 'snapshot' }> =>
        event.kind === 'snapshot' && event.path === prefsPath(uid));
}

function confirmed(event: ReturnType<typeof preferencesFor>[number]) {
    return !event.snapshot.fromCache && !event.snapshot.hasPendingWrites;
}

async function confirmation(page: Page, uid: string) {
    await expect.poll(async () => preferencesFor(await history(page), uid).some(confirmed)).toBe(true);
    return preferencesFor(await history(page), uid).find(confirmed)!;
}

function expectMountAfterRead(events: Event[], read: Event, page: 'dashboard' | 'wizard') {
    const mount = events.findIndex(event => event.kind === 'dashboard' || event.kind === 'wizard');
    expect(events[mount]).toMatchObject({ kind: page, hash: page === 'wizard' ? setupHash : dashboardHash });
    const confirmedIndex = events.findIndex(event => JSON.stringify(event) === JSON.stringify(read));
    expect(confirmedIndex).toBeGreaterThanOrEqual(0);
    expect(mount).toBeGreaterThan(confirmedIndex);
}

async function initialReads(page: Page, uid: string) {
    await expect.poll(async () => {
        const paths = (await history(page)).filter(event => event.kind === 'snapshot')
            .map(event => event.path.replace('users/' + uid + '/', ''));
        return [...new Set(paths)].sort();
    }).toEqual(financeReads);
}

async function armNetwork(page: Page, online: boolean) {
    await page.evaluate(async online => {
        const setOnline = window.setupTest.setOnline;
        if (!setOnline) throw new Error('Finance Firestore instance was not captured');
        await setOnline(online);
    }, online);
}

function firestoreRoot() {
    const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
    expect(host).toMatch(/^(localhost|127\.0\.0\.1):8080$/);
    return 'http://' + host + '/v1/projects/demo-purple-planning/databases/(default)/documents';
}

async function verifiedFixture(
    page: Page, request: APIRequestContext, tag: string,
    preferences: Record<string, string | boolean> | null = { onboardingCompleted: true, currency: 'USD', userName: 'Returning' },
    withAccount = true,
) {
    await expect(login(page)).toBeVisible();
    expect(new URL(page.url()).port).toBe('3001');
    const id = randomUUID();
    const email = 'signin-' + tag + '-' + id + '@example.com';
    const response = await createEmulatorAccount(page, email, password);
    const { localId: uid } = await response.json() as { localId: string };
    expect(uid).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(await pageAuth(page)).toBeNull();
    const account = { id: 'checking-' + id, name: tag + ' Checking', type: 'checking', balance: 437 };
    const root = firestoreRoot() + '/users/' + uid;
    const options = { headers: { Authorization: 'Bearer owner' }, maxRedirects: 0 };
    async function seedAndRead(path: string, row: Record<string, string | number | boolean>) {
        const fields = Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
            typeof value === 'number' ? { doubleValue: value } :
                typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value },
        ]));
        const seed = await request.patch(root + '/' + path, { ...options, data: { fields } });
        expect(seed.ok(), 'Seed the known local fixture UID').toBe(true);
        const read = await request.get(root + '/' + path, options);
        expect(read.ok()).toBe(true);
        expect((await read.json()).fields).toEqual(fields);
    }
    if (preferences) await seedAndRead(preferencesPath, preferences);
    else expect((await request.get(root + '/' + preferencesPath, options)).status()).toBe(404);
    if (withAccount) await seedAndRead('accounts/' + account.id, account);
    const accounts = await request.get(root + '/accounts', options);
    expect(accounts.ok()).toBe(true);
    expect(((await accounts.json()).documents ?? []).map((doc: { name: string }) => doc.name.split('/').pop()))
        .toEqual(withAccount ? [account.id] : []);
    return { fixture: { uid, email, account }, before: { preferences, accounts: withAccount ? [account] : [] } };
}

async function savedData(page: Page, request: APIRequestContext, uid: string) {
    expect(await pageAuth(page)).toBe(uid);
    const store = await financeEmulator(page, request);
    expect(store.uid).toBe(uid);
    const preferences = await store.get(preferencesPath);
    const accounts = (await store.list('accounts') as Account[]).sort((a, b) => a.id.localeCompare(b.id));
    // The list helper uses the document ID for id. Check the stored fields too.
    await Promise.all(accounts.map(async account => {
        expect(await store.get('accounts/' + account.id)).toEqual(account);
    }));
    return { preferences, accounts };
}

async function signIn(page: Page, fixture: Fixture, enteredPassword = password) {
    await page.getByPlaceholder('name@example.com').fill(fixture.email);
    await page.locator('input[type="password"]').fill(enteredPassword);
    await submit(page).click();
}

async function showAccount(page: Page, account: Account) {
    await expect(page).toHaveURL(/#\/dashboard$/);
    await dashboard(page).click();
    const dialog = page.getByRole('dialog', { name: 'Manage Accounts' });
    const balance = '$' + account.balance.toLocaleString('en-US');
    await expect(dialog.getByText(account.name, { exact: true })).toBeVisible();
    await expect(dialog.getByText(balance, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
}

async function showWait(page: Page, alternative: ReturnType<typeof wizard> | ReturnType<typeof dashboard>) {
    const waiting = page.getByText(waitingBody, { exact: true });
    await expect(waiting.or(alternative)).toBeVisible();
    expect(await waiting.isVisible(), waitingBody).toBe(true);
    await expect(refresh(page)).toBeEnabled();
    await expect(login(page)).toHaveCount(0);
    await expect(wizard(page)).toHaveCount(0);
    await expect(dashboard(page)).toHaveCount(0);
    expect((await history(page)).filter(event => event.kind === 'dashboard' || event.kind === 'wizard')).toEqual([]);
}

test.beforeEach(async ({ page }) => {
    await observePage(page);
});

test('R1 signed-in read failure stays visible and Refresh reloads the same account', async ({ page, request }, testInfo) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'terminal');
    await page.evaluate(uid => { window.setupTest.terminalUid = uid; }, fixture.uid);
    try {
        await signIn(page, fixture);
        const path = prefsPath(fixture.uid);
        await expect.poll(async () => (await history(page)).some(event => event.kind === 'error' && event.path === path)).toBe(true);
        const events = await history(page);
        const error = events.find(event => event.kind === 'error' && event.path === path);
        if (!error || error.kind !== 'error') throw new Error('Missing terminal preferences callback');
        expect(events.filter(event => 'id' in event && event.id === error.id).map(event => event.kind))
            .toEqual(['subscribe', 'error']);
        expect(preferencesFor(events, fixture.uid)).toEqual([]);
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
        const alert = page.getByRole('alert').filter({ hasText: errorBody });
        const formVisible = await login(page).isVisible();
        console.log('R1 Auth ' + fixture.uid + ' active preferences listener ' + error.id + ' terminal error, zero successes; Login='
            + formVisible + ', alert=' + await alert.isVisible() + '; full saved records unchanged');
        expect(await alert.isVisible(), 'R1 data-load alert after the active preferences listener fails').toBe(true);
        await expect(refresh(page)).toBeEnabled();
        await expect(login(page)).toHaveCount(0);
        await expect(dashboard(page)).toHaveCount(0);
        await expect(wizard(page)).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('alert-' + testInfo.project.outputDir.split(/[/\\]/).at(-1) + '.png') });
        await expect(alert).toBeVisible();
        const originalDocument = await page.evaluate(() => {
            window.setupTest.terminalUid = undefined;
            return window.setupTest.documentId;
        });
        const reloaded = page.waitForEvent('framenavigated', {
            predicate: frame => frame === page.mainFrame(),
            timeout: 5000,
        }).then(() => true, () => false);
        await refresh(page).click();
        const didReload = await reloaded;
        if (!didReload) {
            const activeUid = await pageAuth(page);
            expect(activeUid).toBe(fixture.uid);
            console.log('R1 Refresh did not reload; Auth remains signed in as ' + activeUid);
        }
        expect(didReload, 'R1 Refresh starts a main-frame document reload with Auth still signed in').toBe(true);
        const navigation = await page.evaluate(() => ({
            documentId: window.setupTest.documentId,
            type: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type,
        }));
        expect(navigation.documentId).not.toBe(originalDocument);
        expect(navigation.type).toBe('reload');
        const read = await confirmation(page, fixture.uid);
        expect((await history(page)).find(event => event.kind === 'subscribe' && event.id === read.id))
            .toMatchObject({ path });
        expect(read.snapshot.data).toMatchObject({ onboardingCompleted: true });
        await showAccount(page, fixture.account);
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
        console.log('R1 reload confirmed by navigation entry; fresh preferences subscription ' + read.id
            + ' for the same UID; Dashboard account, balance and full saved records match');
    } finally {
        await page.evaluate(() => { window.setupTest.terminalUid = undefined; });
    }
});

test('R2 uncached offline sign-in waits before showing Dashboard or setup', async ({ page, request }, testInfo) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'offline');
    await armNetwork(page, false);
    try {
        await signIn(page, fixture);
        await initialReads(page, fixture.uid);
        expect(await pageAuth(page)).toBe(fixture.uid);
        const [miss] = preferencesFor(await history(page), fixture.uid);
        expect(miss.snapshot).toEqual({ fromCache: true, hasPendingWrites: false, exists: false });
        const paths = [...new Set((await history(page)).filter(event => event.kind === 'snapshot').map(event => event.path))];
        console.log('R2 first callback paths: ' + paths.join(', '));
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
        await expect(wizard(page).or(page.getByText(waitingBody, { exact: true }))).toBeVisible();
        const events = await history(page);
        const wizardVisible = await wizard(page).isVisible();
        if (wizardVisible) {
            await expect(page).toHaveURL(/#\/onboarding$/);
            expect(events.some(event => event.kind === 'wizard' && event.hash === setupHash)).toBe(true);
        }
        console.log('R2 Auth ' + fixture.uid + '; 12 first reads, preferences cache-only miss; hash='
            + new URL(page.url()).hash + ', wizard visible=' + wizardVisible + '; full saved records unchanged');
        await showWait(page, wizard(page));
        await page.evaluate(hash => { location.hash = hash; }, setupHash);
        await expect(page).toHaveURL(/#\/onboarding$/);
        await showWait(page, wizard(page));
        await page.screenshot({ path: testInfo.outputPath('waiting-' + testInfo.project.outputDir.split(/[/\\]/).at(-1) + '.png') });

        await armNetwork(page, true);
        const read = await confirmation(page, fixture.uid);
        expect(read.snapshot.data).toMatchObject({ onboardingCompleted: true });
        await showAccount(page, fixture.account);
        expectMountAfterRead(await history(page), read, 'dashboard');
        expect(await savedData(page, request, fixture.uid)).toEqual(before);

        await page.reload();
        const reloadRead = await confirmation(page, fixture.uid);
        expect(reloadRead.snapshot.data).toMatchObject({ onboardingCompleted: true });
        await showAccount(page, fixture.account);
        expectMountAfterRead(await history(page), reloadRead, 'dashboard');
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
        console.log('R2 confirmed true before Dashboard on reconnect and reload; full saved records match for the same UID');
    } finally {
        await armNetwork(page, true);
    }
});

test('R2a cached preferences need metadata-only server confirmation', async ({ page, context, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'metadata');
    await signIn(page, fixture);
    await confirmation(page, fixture.uid);
    await showAccount(page, fixture.account);
    await page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        await auth.signOut();
    });
    await expect(login(page)).toBeVisible();
    expect(await pageAuth(page)).toBeNull();
    await page.close();

    const fresh = await context.newPage();
    await observePage(fresh);
    await fresh.goto('/');
    await expect(login(fresh)).toBeVisible();
    await armNetwork(fresh, false);
    try {
        await signIn(fresh, fixture);
        await initialReads(fresh, fixture.uid);
        expect(await pageAuth(fresh)).toBe(fixture.uid);
        const [cached] = preferencesFor(await history(fresh), fixture.uid);
        expect(cached.snapshot).toMatchObject({ fromCache: true, hasPendingWrites: false, exists: true, data: before.preferences });
        await showWait(fresh, dashboard(fresh));
        await armNetwork(fresh, true);
        const read = await confirmation(fresh, fixture.uid);
        expect(read.id).toBe(cached.id);
        expect(read.snapshot).toEqual({ ...cached.snapshot, fromCache: false });
        await showAccount(fresh, fixture.account);
        expectMountAfterRead(await history(fresh), read, 'dashboard');
        expect(await savedData(fresh, request, fixture.uid)).toEqual(before);
        console.log('R2a listener ' + read.id + ' confirmed the same document with only fromCache changing; stored records match');
    } finally {
        await armNetwork(fresh, true);
    }
});

test('R2b a server-backed snapshot with pending writes does not confirm setup', async ({ page, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'pending');
    await page.evaluate(uid => { window.setupTest.holdUid = uid; }, fixture.uid);
    try {
        await signIn(page, fixture);
        await initialReads(page, fixture.uid);
        expect(await pageAuth(page)).toBe(fixture.uid);
        const [pending] = preferencesFor(await history(page), fixture.uid);
        expect(pending.snapshot).toMatchObject({ fromCache: false, hasPendingWrites: true, exists: true, data: before.preferences });
        await expect(page.getByText(waitingBody, { exact: true }).or(dashboard(page))).toBeVisible();
        const whileHeld = await history(page);
        expect(preferencesFor(whileHeld, fixture.uid)).toEqual([pending]);
        console.log('R2b server-backed pending snapshot held confirmation; Dashboard mounted='
            + whileHeld.some(event => event.kind === 'dashboard'));
        await showWait(page, dashboard(page));
        await page.evaluate(() => window.setupTest.release!());
        const read = await confirmation(page, fixture.uid);
        expect(read.id).toBe(pending.id);
        expect(read.snapshot).toEqual({ ...pending.snapshot, hasPendingWrites: false });
        await showAccount(page, fixture.account);
        expectMountAfterRead(await history(page), read, 'dashboard');
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
    } finally {
        await page.evaluate(() => {
            window.setupTest.holdUid = undefined;
            window.setupTest.release?.();
        });
    }
});

test('G1 legacy saved preferences and account survive normal sign-in and reload', async ({ page, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'legacy', { onboardingCompleted: true });
    await signIn(page, fixture);
    await showAccount(page, fixture.account);
    await page.evaluate(hash => { location.hash = hash; }, setupHash);
    await showAccount(page, fixture.account);
    await page.reload();
    await showAccount(page, fixture.account);
    expect(await savedData(page, request, fixture.uid)).toEqual(before);
});

test('G1 a completed user cannot open any exact setup URL variant', async ({ page, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'variants');
    await signIn(page, fixture);
    await confirmation(page, fixture.uid);
    await showAccount(page, fixture.account);
    for (const hash of [setupHash, '#/onboarding/', '#/ONBOARDING', '#/%6Fnboarding']) {
        const attempted = await page.evaluate(hash => {
            location.hash = hash;
            return location.hash;
        }, hash);
        expect(attempted).toBe(hash);
        await showAccount(page, fixture.account);
        expect((await history(page)).filter(event => event.kind === 'wizard')).toEqual([]);
        console.log('G1 attempted ' + attempted + ' and reached ' + new URL(page.url()).hash + ' with zero wizard mounts');
    }
    await page.reload();
    await showAccount(page, fixture.account);
    expect(await savedData(page, request, fixture.uid)).toEqual(before);
});

for (const [tag, preferences] of [
    ['missing', null],
    ['false', { onboardingCompleted: false }],
    ['absent', { currency: 'USD' }],
] as const) {
    test('G2 a confirmed ' + tag + ' completion value opens the first setup step', async ({ page, request }) => {
        await page.goto('/');
        const { fixture, before } = await verifiedFixture(page, request, tag, preferences, false);
        await signIn(page, fixture);
        const read = await confirmation(page, fixture.uid);
        expect(read.snapshot.exists).toBe(preferences !== null);
        expect(read.snapshot.data).toEqual(preferences ?? undefined);
        await expect(wizard(page)).toBeVisible();
        expectMountAfterRead(await history(page), read, 'wizard');
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
        if (tag !== 'missing') return;

        const name = 'New ' + fixture.account.name;
        await page.getByPlaceholder('e.g. Alex').fill('Synthetic');
        await page.getByRole('button', { name: 'Next Step' }).click();
        await page.getByPlaceholder('e.g. Chase Sapphire').fill(name);
        await page.getByPlaceholder('0.00', { exact: true }).fill(String(fixture.account.balance));
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.getByRole('button', { name: 'Build Wealth', exact: true }).click();
        await page.getByRole('button', { name: 'Set Goal & Continue' }).click();
        await page.getByRole('button', { name: 'Go to Dashboard' }).click();
        await expect(page).toHaveURL(/#\/dashboard$/);
        const saved = await savedData(page, request, fixture.uid);
        expect(saved.preferences).toMatchObject({ onboardingCompleted: true });
        expect(saved.accounts).toHaveLength(1);
        const [account] = saved.accounts;
        expect(account).toMatchObject({ name, type: 'checking', balance: fixture.account.balance });
        expect(account.id).toBeTruthy();
        await page.reload();
        await showAccount(page, account);
        expect(await savedData(page, request, fixture.uid)).toEqual(saved);
        console.log('G2 setup wrote exactly one checking account with the same ID and balance after reload');
    });
}

test('G2 an offline missing document opens setup only after a confirmed missing read', async ({ page, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'absent-offline', null, false);
    await armNetwork(page, false);
    try {
        await signIn(page, fixture);
        await initialReads(page, fixture.uid);
        const [cached] = preferencesFor(await history(page), fixture.uid);
        expect(cached.snapshot).toEqual({ fromCache: true, hasPendingWrites: false, exists: false });
        await showWait(page, wizard(page));
        expect(await savedData(page, request, fixture.uid)).toEqual(before);

        await armNetwork(page, true);
        const read = await confirmation(page, fixture.uid);
        expect(read.id).toBe(cached.id);
        expect(read.snapshot).toEqual({ fromCache: false, hasPendingWrites: false, exists: false });
        await expect(wizard(page)).toBeVisible();
        expectMountAfterRead(await history(page), read, 'wizard');
        expect(await savedData(page, request, fixture.uid)).toEqual(before);
        console.log('G2 confirmed absence before first wizard mount; preferences still missing and accounts empty');
    } finally {
        await armNetwork(page, true);
    }
});

test('P2 only a confirmed missing snapshot can reopen setup after completion', async ({ page, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'reset');
    await signIn(page, fixture);
    const initial = await confirmation(page, fixture.uid);
    expect(initial.snapshot.data).toMatchObject({ onboardingCompleted: true });
    await showAccount(page, fixture.account);

    await page.evaluate(() => window.setupTest.deliverMissing!(true));
    await expect(dashboard(page)).toBeVisible();
    let events = await history(page);
    expect(preferencesFor(events, fixture.uid).at(-1)).toMatchObject({
        id: initial.id, snapshot: { fromCache: true, hasPendingWrites: false, exists: false },
    });
    expect(events.filter(event => event.kind === 'wizard')).toEqual([]);
    expect(await savedData(page, request, fixture.uid)).toEqual(before);

    await page.evaluate(() => window.setupTest.deliverMissing!(false));
    await expect(wizard(page)).toBeVisible();
    events = await history(page);
    const reset = preferencesFor(events, fixture.uid).at(-1)!;
    expect(reset).toMatchObject({ id: initial.id, snapshot: { fromCache: false, hasPendingWrites: false, exists: false } });
    const wizardMounts = events.filter(event => event.kind === 'wizard');
    expect(wizardMounts).toEqual([{ kind: 'wizard', hash: setupHash }]);
    expect(events.indexOf(wizardMounts[0])).toBeGreaterThan(events.indexOf(reset));
    expect(await savedData(page, request, fixture.uid)).toEqual(before);
    console.log('P2 cache-only miss kept Dashboard open; confirmed miss opened setup; stored records match');
});

test('G3 a protected URL with an active session still shows the read-failure alert', async ({ page, context, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'direct-failure');
    await signIn(page, fixture);
    await showAccount(page, fixture.account);
    const fresh = await context.newPage();
    await observePage(fresh, fixture.uid);
    await fresh.goto(new URL('/#/dashboard', page.url()).href);
    await expect(fresh.getByRole('alert').filter({ hasText: errorBody })).toBeVisible();
    await expect(refresh(fresh)).toBeEnabled();
    await expect(login(fresh)).toHaveCount(0);
    await expect(dashboard(fresh)).toHaveCount(0);
    await expect(wizard(fresh)).toHaveCount(0);
    expect(await savedData(fresh, request, fixture.uid)).toEqual(before);
});

test('R7 Sign out leaves the read-failure screen and keeps the saved records', async ({ page, context, request }) => {
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'failure-sign-out');
    await signIn(page, fixture);
    await showAccount(page, fixture.account);
    const fresh = await context.newPage();
    await observePage(fresh, fixture.uid);
    await fresh.goto(new URL('/#/dashboard', page.url()).href);
    const alert = fresh.getByRole('alert').filter({ hasText: errorBody });
    await expect(alert).toBeVisible();
    expect(await savedData(fresh, request, fixture.uid)).toEqual(before);

    await fresh.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(login(fresh)).toBeVisible();
    await expect(alert).toHaveCount(0);
    expect(await pageAuth(fresh)).toBeNull();

    await fresh.evaluate(() => { window.setupTest.terminalUid = undefined; });
    await signIn(fresh, fixture);
    await showAccount(fresh, fixture.account);
    expect(await savedData(fresh, request, fixture.uid)).toEqual(before);
});

test('R8 signing in again beside another open tab opens Dashboard', async ({ page, context, request }) => {
    // The first tab reads for both tabs. It learns of a sign-in made in the second
    // tab from a check every 800 ms. Hold that check until the reads are refused.
    await page.addInitScript(() => {
        const setRealInterval = window.setInterval.bind(window);
        const signInCheck = { held: false, started: 0 };
        Object.assign(window, {
            signInCheck,
            setInterval: (handler: () => void, delay?: number) => {
                if (delay !== 800) return setRealInterval(handler, delay);
                signInCheck.started++;
                return setRealInterval(() => { if (!signInCheck.held) handler(); }, delay);
            },
        });
    });
    const holdSignInCheck = (held: boolean) => page.evaluate(held => {
        const { signInCheck } = window as unknown as { signInCheck: { held: boolean; started: number } };
        signInCheck.held = held;
        return signInCheck.started;
    }, held);
    await page.goto('/');
    const { fixture, before } = await verifiedFixture(page, request, 'two-tabs');
    await signIn(page, fixture);
    await showAccount(page, fixture.account);
    const second = await context.newPage();
    await observePage(second);
    await second.goto(new URL('/#/dashboard', page.url()).href);
    await expect(dashboard(second)).toBeVisible();
    second.once('dialog', dialog => void dialog.accept());
    await second.locator('aside:visible').getByText('Logout', { exact: true }).click();
    await expect(login(second)).toBeVisible();
    await expect(login(page)).toBeVisible();

    expect(await holdSignInCheck(true), 'The first tab checks for sign-ins every 800 ms').toBeGreaterThan(0);
    await signIn(second, fixture);
    await expect.poll(async () => (await history(second)).some(event => event.kind === 'error')).toBe(true);
    await holdSignInCheck(false);
    await showAccount(second, fixture.account);
    await expect(second.getByText(errorBody, { exact: true })).toHaveCount(0);
    expect(await savedData(second, request, fixture.uid)).toEqual(before);
    await showAccount(page, fixture.account);
});

test('G4 protected visits require sign-in and a wrong password stays on the form', async ({ page, request }) => {
    await page.goto('/#/dashboard');
    await expect(page).toHaveURL(/#\/$/);
    const { fixture } = await verifiedFixture(page, request, 'bad-password');
    await signIn(page, fixture, 'incorrect-password-123');
    await expect(page.getByText('Invalid email or password', { exact: true })).toBeVisible();
    await expect(login(page)).toBeVisible();
    expect(await pageAuth(page)).toBeNull();
});
