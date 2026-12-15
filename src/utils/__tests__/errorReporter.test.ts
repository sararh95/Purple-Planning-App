import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Source = 'boundary' | 'onerror' | 'unhandledrejection';
type Note = Record<string, unknown>;
type FakeDependencies = {
    enabled: boolean;
    allowDev: boolean;
    version: string;
    origin: () => string;
    route: () => string;
    observeAuth: (notify: (signedIn: boolean) => void) => () => void;
    send: (note: Note) => unknown;
};
type ReporterModule = {
    classifyError: (source: Source, error: unknown) => string;
    normalizeRoute: (route: string) => string;
    parseFrames: (stack: string, origin: string) => unknown[];
    createErrorReporter: (dependencies: FakeDependencies) => (source: Source, error: unknown) => void;
};

// Keep the baseline failure on assertions about the feature, including before
// the new modules exist. Once present, their exports are exercised directly.
const reporters = import.meta.glob<ReporterModule>('../errorReporter.ts', { eager: true });
const contracts = import.meta.glob<Record<string, unknown>>([
    '../../config/clientErrorContract.ts',
    '../../../functions/src/clientErrorContract.ts',
], { eager: true });
const origin = 'https://app.example.test';
const version = 'a'.repeat(40);

function reporter() {
    const module = Object.values(reporters)[0];
    expect(module, 'A1 should expose the browser reporter').toBeDefined();
    return module;
}

function harness(overrides: Partial<FakeDependencies> = {}) {
    let updateAuth: (signedIn: boolean) => void = () => {};
    const send = vi.fn();
    const unsubscribe = vi.fn();
    const report = reporter().createErrorReporter({
        enabled: true,
        allowDev: false,
        origin: () => origin,
        route: () => '/budget',
        version,
        observeAuth: notify => {
            updateAuth = notify;
            return unsubscribe;
        },
        send,
        ...overrides,
    });
    return { report, send, unsubscribe, auth: (signedIn: boolean) => updateAuth(signedIn) };
}

function withFrame(line = 1) {
    const error = new Error('CANARYJANE 98765.43 CANARY@EXAMPLE.TEST');
    error.stack = `Error: ${error.message}\n    at render (${origin}/assets/index-AbCd12_-\.js:${line}:20)`;
    return error;
}

afterEach(() => vi.useRealTimers());

describe('A1 browser error reporter', () => {
    it.each([
        ['boundary', new Error('test'), 'render_crash'],
        ['onerror', new Error('test'), 'uncaught_error'],
        ['unhandledrejection', new Error('test'), 'unhandled_rejection'],
        ['unhandledrejection', 'test', 'rejection_not_error'],
        ['onerror', new TypeError('Failed to fetch dynamically imported module'), 'chunk_load_failed'],
        ['onerror', new Error('Loading chunk 123 failed.'), 'chunk_load_failed'],
        ['unhandledrejection', new TypeError('NetworkError when attempting to fetch resource.'), 'network_failed'],
        ['boundary', Object.assign(new Error('test'), { name: 'FirebaseError', code: 'permission-denied' }), 'firebase_permission_denied'],
        ['onerror', Object.assign(new Error('test'), { name: 'FirebaseError', code: 'functions/unavailable' }), 'firebase_unavailable'],
        ['onerror', Object.assign(new Error('test'), { name: 'FirebaseError', code: 'auth/unknown' }), 'firebase_other'],
    ] as const)('classifies %s %s as %s', (source, error, expected) => {
        expect(reporter().classifyError(source, error)).toBe(expected);
    });

    it('keeps same-origin Chrome and Firefox bundle frames with bounded integer positions', () => {
        const stack = [
            `    at render (${origin}/assets/index-AbCd12_-.js:1:10000000)`,
            `run@${origin}/assets/worker-12345678.js:10000000:1`,
            `    at ${origin}/assets/worker-12345678.js:0:1`,
            `    at ${origin}/assets/worker-12345678.js:1:10000001`,
            `    at ${origin}/assets/sub/worker-12345678.js:1:1`,
            '    at https://foreign.example.test/assets/index-AbCd12_-.js:1:4',
            'run@chrome-extension://example/assets/index-AbCd12_-.js:1:4',
        ].join('\n');
        expect(reporter().parseFrames(stack, origin)).toEqual([
            { file: 'assets/index-AbCd12_-.js', line: 1, col: 10_000_000 },
            { file: 'assets/worker-12345678.js', line: 10_000_000, col: 1 },
        ]);
        expect(reporter().parseFrames(Array(12).fill(stack.split('\n')[0]).join('\n'), origin)).toHaveLength(8);
    });

    it.each(['/goals/jane', '/budget?x=1', '/budget#x', '%2Fbudget', 'budget', '../budget', '/BUDGET'])(
        'maps %s to other',
        route => expect(reporter().normalizeRoute(route)).toBe('other'),
    );

    it('sends only the six fields and derives no fields from the message', async () => {
        const { auth, report, send } = harness();
        const error = withFrame();
        error.name = 'CANARYJANE';
        error.message += `\n    at ${origin}/assets/Canary-12345678.js:500:200`;
        error.stack = `${error.name}: ${error.message}\n    at ${origin}/assets/index-AbCd12_-.js:1:20`;
        report('onerror', error);
        auth(true);
        await Promise.resolve();
        expect(send).toHaveBeenCalledExactlyOnceWith({
            source: 'onerror', code: 'uncaught_error', name: 'Other', version, route: '/budget',
            frames: [{ file: 'assets/index-AbCd12_-.js', line: 1, col: 20 }],
        });
    });

    it('drops invalid runtime source and versions before calling the SDK', async () => {
        const badSource = harness();
        badSource.report('CANARY_SOURCE' as Source, withFrame());
        badSource.auth(true);
        await Promise.resolve();
        expect(badSource.send).not.toHaveBeenCalled();
        for (const badVersion of ['CANARY_VERSION', 'dev', 'A'.repeat(40), 'a'.repeat(40) + '\n']) {
            const { auth, report, send } = harness({ version: badVersion });
            report('onerror', withFrame());
            auth(true);
            await Promise.resolve();
            expect(send).not.toHaveBeenCalled();
        }
    });

    it('allows dev in the emulator and keeps a disabled reporter silent', async () => {
        const emulator = harness({ version: 'dev', allowDev: true });
        const disabled = harness({ enabled: false });
        for (const fixture of [emulator, disabled]) {
            fixture.report('onerror', withFrame());
            fixture.auth(true);
        }
        await Promise.resolve();
        expect(emulator.send).toHaveBeenCalledOnce();
        expect(disabled.send).not.toHaveBeenCalled();
    });

    it('reserves five slots synchronously and dedupes a burst before sign-in', async () => {
        const { auth, report, send } = harness();
        for (let line = 1; line <= 10; line++) {
            report('onerror', withFrame(line));
            report('onerror', withFrame(line));
        }
        expect(send).not.toHaveBeenCalled();
        auth(true);
        await Promise.resolve();
        expect(send).toHaveBeenCalledTimes(5);
        expect(send.mock.calls.map(([note]) => note.frames[0].line)).toEqual([1, 2, 3, 4, 5]);
    });

    it('sends a buffered report at 9,999 ms and drops one at 10,000 ms', async () => {
        vi.useFakeTimers();
        const inTime = harness();
        const late = harness();
        inTime.report('onerror', withFrame());
        late.report('onerror', withFrame());
        await vi.advanceTimersByTimeAsync(9_999);
        inTime.auth(true);
        await vi.advanceTimersByTimeAsync(1);
        late.auth(true);
        await Promise.resolve();
        expect(inTime.send).toHaveBeenCalledOnce();
        expect(late.send).not.toHaveBeenCalled();
    });

    it('swallows its own synchronous and asynchronous failures and sends no follow-up report', async () => {
        vi.useFakeTimers();
        const ownError = new Error('CANARY_OWN_FAILURE');
        const startup = harness({ observeAuth: () => { throw ownError; } });
        const synchronous = vi.fn(() => { throw ownError; });
        const asynchronous = vi.fn(async () => { throw ownError; });
        const syncReport = harness({ send: synchronous });
        const asyncReport = harness({ send: asynchronous });
        for (const { auth, report } of [startup, syncReport, asyncReport]) {
            expect(() => report('onerror', withFrame())).not.toThrow();
            expect(() => auth(true)).not.toThrow();
        }
        await vi.runAllTimersAsync();
        expect(startup.send).not.toHaveBeenCalled();
        expect(synchronous).toHaveBeenCalledOnce();
        expect(asynchronous).toHaveBeenCalledOnce();
    });

    it('keeps the server and browser contracts identical and tied to App.tsx routes', () => {
        const paths = Object.keys(contracts);
        expect(paths).toHaveLength(2);
        const browserPath = '../../config/clientErrorContract.ts';
        expect(readFileSync(new URL(browserPath, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
            .toBe(readFileSync(new URL('../../../functions/src/clientErrorContract.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
        const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
        const routes = [...app.matchAll(/<Route path="([^"]+)"/g)].map(match => match[1]).filter(path => path !== '*');
        expect(contracts[browserPath].CLIENT_ERROR_ROUTES).toEqual([...routes, 'other']);
    });

    if (process.env.A1_VERIFY_DIST === 'true') {
        it('matches the contract for every emitted JavaScript asset', () => {
            const files = readdirSync(new URL('../../../dist/assets/', import.meta.url)).filter(file => file.endsWith('.js'));
            expect(files.length).toBeGreaterThan(0);
            const contract = contracts['../../config/clientErrorContract.ts'];
            for (const file of files) expect(`assets/${file}`).toMatch(contract.CLIENT_ERROR_FILE_PATTERN as RegExp);
        });
    }
});
