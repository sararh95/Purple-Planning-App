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
    'accounts', 'bnpl_plans', 'budgets', 'debts', 'goals', 'incomeSources',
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
                }, error);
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


const say = (line: string) => console.log('R7D ' + line);
const look = async (page: Page) => page.evaluate(() => ({ hash: location.hash, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 160),
    pulse: document.querySelectorAll('.animate-pulse').length,
    open: (() => { const seen = new Map<string, string>(); for (const e of window.setupTest.events as any[]) if (e.path) { const k = e.id + ' ' + e.path.replace(/^users\/[^/]+\//, ''); seen.set(k, (seen.get(k) ?? '') + e.kind[0]); } return [...seen].slice(-14).map(([k, v]) => k + ':' + v); })() })).catch(error => String(error));

// A: as the repository test (two tabs, sign out on the failure screen). B: the same with the first tab closed.
// C: two tabs, no failure, the normal Logout in the menu.
for (const kind of ['A', 'B', 'C'] as const) for (let round = 1; round <= (kind === 'A' ? 40 : 15); round++) {
    test(`${kind}${round}`, async ({ page, context, request }) => {
        test.setTimeout(150_000);
        await observePage(page);
        await page.goto('/');
        const { fixture } = await verifiedFixture(page, request, 'diagnose');
        await signIn(page, fixture);
        await showAccount(page, fixture.account);
        const fresh = await context.newPage();
        await observePage(fresh, kind === 'C' ? undefined : fixture.uid);
        await fresh.goto(new URL('/#/dashboard', page.url()).href);
        if (kind === 'C') await expect(dashboard(fresh)).toBeVisible({ timeout: 40_000 });
        else await expect(fresh.getByRole('alert').filter({ hasText: errorBody })).toBeVisible({ timeout: 40_000 });
        if (kind === 'B') await page.close();
        if (kind === 'C') { fresh.once('dialog', d => void d.accept()); await fresh.locator('aside:visible').getByText('Logout', { exact: true }).click(); }
        else await fresh.getByRole('button', { name: 'Sign out', exact: true }).click();
        await expect(login(fresh)).toBeVisible({ timeout: 40_000 });
        await fresh.evaluate(() => { window.setupTest.terminalUid = undefined; });
        const lines: string[] = []; let start = Date.now();
        fresh.on('console', m => { const t = m.text(); if (/Firestore/.test(t)) lines.push(`${Date.now() - start} ${t.replace(/\s+/g, ' ').replace(/^.*Firestore \([^)]*\): /, '').slice(0, 260)}`); });
        const debug = await fresh.evaluate(async () => {
            const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /firebase_firestore\.js/.test(n));
            if (!url) return 'no module'; const sdk = await import(/* @vite-ignore */ url); sdk.setLogLevel('debug'); return 'debug on';
        });
        start = Date.now();
        await signIn(fresh, fixture);
        const opened = await dashboard(fresh).waitFor({ state: 'visible', timeout: 25_000 }).then(() => true, () => false);
        say(`${kind}${round} ${opened ? 'ok' : 'HUNG'} ${Date.now() - start} ms`);
        const took = Date.now() - start;
        if (took > 8000) for (const l of lines.filter(l => !/documentChange|IndexedDb|SimpleDb|firestore_sequence_number|firestore_clients/.test(l)).slice(-140)) say('    ' + l.slice(0, 200));
        if (!opened) {
            say('  tab with the problem: ' + JSON.stringify(await look(fresh)));
            if (kind !== 'B') say('  other tab: ' + JSON.stringify(await look(page)));
            const later = await dashboard(fresh).waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
            say(`  opened by itself after a longer wait: ${later} ${Date.now() - start} ms`);
        }
    });
}
