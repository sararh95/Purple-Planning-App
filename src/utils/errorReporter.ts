import {
    CLIENT_ERROR_MAX_FRAMES, CLIENT_ERROR_NAMES, CLIENT_ERROR_ROUTES, isClientErrorFrame, isClientErrorReport,
    type ClientErrorFrame, type ClientErrorReport,
} from '../config/clientErrorContract';
import { CLIENT_ERROR_REPORTS_ENABLED } from '../config/features';

type Source = ClientErrorReport['source'];
type Route = ClientErrorReport['route'];
type Dependencies = {
    enabled: boolean;
    allowDev: boolean;
    version: string;
    origin: () => string;
    route: () => string;
    observeAuth: (notify: (signedIn: boolean) => void) => void;
    send: (report: ClientErrorReport) => unknown;
};
type PendingReport = {
    report: ClientErrorReport;
    expiry: number;
    timer: ReturnType<typeof setTimeout>;
};

const SIGN_IN_WAIT_MS = 10_000;
const PAGE_LIMIT = 5;
const CHROME_FRAME = /^at (?:.*? \()?((?:https?:\/\/)[^\s()]+):([0-9]{1,8}):([0-9]{1,8})\)?$/;
const FIREFOX_FRAME = /^[^@]*@((?:https?:\/\/)[^\s()]+):([0-9]{1,8}):([0-9]{1,8})$/;

export function classifyError(source: Source, error: unknown): ClientErrorReport['code'] {
    if (error instanceof Error) {
        if (error.name === 'FirebaseError') {
            const code = (error as Error & { code?: unknown }).code;
            const name = typeof code === 'string' ? code.split('/').pop() : undefined;
            if (name === 'permission-denied') return 'firebase_permission_denied';
            if (name === 'unavailable') return 'firebase_unavailable';
            return 'firebase_other';
        }
        if (/loading chunk .* failed|failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(error.message)) {
            return 'chunk_load_failed';
        }
        if (/failed to fetch|networkerror|network request failed|load failed/i.test(error.message)) {
            return 'network_failed';
        }
    }
    if (source === 'boundary') return 'render_crash';
    if (source === 'onerror') return 'uncaught_error';
    return error instanceof Error ? 'unhandled_rejection' : 'rejection_not_error';
}

export function normalizeRoute(route: string): Route {
    return CLIENT_ERROR_ROUTES.find(candidate => candidate === route) ?? 'other';
}

export function parseFrames(stack: string, origin: string): ClientErrorFrame[] {
    const frames: ClientErrorFrame[] = [];
    const prefix = `${origin}/`;
    for (const line of stack.split('\n')) {
        const match = CHROME_FRAME.exec(line.trim()) ?? FIREFOX_FRAME.exec(line.trim());
        if (!match || !match[1].startsWith(prefix)) continue;
        const frame = { file: match[1].slice(prefix.length), line: Number(match[2]), col: Number(match[3]) };
        if (!isClientErrorFrame(frame)) continue;
        frames.push(frame);
        if (frames.length === CLIENT_ERROR_MAX_FRAMES) break;
    }
    return frames;
}

export function createErrorReporter(dependencies: Dependencies): (source: Source, error: unknown) => void {
    const sentKeys = new Set<string>();
    const pending = new Set<PendingReport>();
    let observing = false;
    let signedIn = false;

    function send(report: ClientErrorReport): void {
        try {
            void Promise.resolve(dependencies.send(report)).catch(() => {});
        } catch {
            // Diagnostics cannot create another error report.
        }
    }

    return (source, error) => {
        try {
            if (!dependencies.enabled || sentKeys.size >= PAGE_LIMIT) return;
            const rawName = error instanceof Error ? error.name : 'Other';
            const name = CLIENT_ERROR_NAMES.find(candidate => candidate === rawName) ?? 'Other';
            let stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : '';
            if (error instanceof Error && typeof error.message === 'string') {
                // Chrome includes the entire message in its stack header, including newlines.
                const header = `${rawName}: ${error.message}\n`;
                if (stack.startsWith(header)) stack = stack.slice(header.length);
            }
            const report = {
                source, name, code: classifyError(source, error),
                frames: parseFrames(stack, dependencies.origin()),
                version: dependencies.version,
                route: normalizeRoute(dependencies.route()),
            };
            if (!isClientErrorReport(report, dependencies.allowDev)) return;

            const key = JSON.stringify(report);
            if (sentKeys.has(key)) return;
            sentKeys.add(key);
            if (signedIn) {
                send(report);
                return;
            }

            const note: PendingReport = {
                report,
                expiry: Date.now() + SIGN_IN_WAIT_MS,
                timer: setTimeout(() => pending.delete(note), SIGN_IN_WAIT_MS),
            };
            pending.add(note);
            if (observing) return;
            observing = true;
            dependencies.observeAuth(nextState => {
                try {
                    signedIn = nextState;
                    if (!signedIn) return;
                    for (const buffered of pending) {
                        pending.delete(buffered);
                        clearTimeout(buffered.timer);
                        if (Date.now() < buffered.expiry) send(buffered.report);
                    }
                } catch {
                    // Auth callbacks are outside the call that queued this report.
                }
            });
        } catch {
            // Errors collecting or sending diagnostics must never affect the app.
        }
    };
}

const emulator = import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === 'true';
const production = import.meta.env.PROD && import.meta.env.MODE === 'production';
const enabled = CLIENT_ERROR_REPORTS_ENABLED && (production || emulator);
let installed = false;

export const reportClientError = createErrorReporter({
    enabled,
    allowDev: emulator,
    version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
    origin: () => window.location.origin,
    route: () => window.location.hash ? window.location.hash.slice(1) : window.location.pathname,
    observeAuth: notify => {
        void import('../config/firebase')
            .then(({ auth }) => { auth.onAuthStateChanged(user => notify(Boolean(user)), () => notify(false)); })
            .catch(() => {});
    },
    send: async report => {
        const [{ auth, functions }, { httpsCallable }] = await Promise.all([
            import('../config/firebase'),
            import('firebase/functions'),
        ]);
        if (auth.currentUser) await httpsCallable<ClientErrorReport>(functions, 'reportClientError')(report);
    },
});

export function installClientErrorReporter(): void {
    try {
        if (!enabled || installed || typeof window === 'undefined') return;
        installed = true;
        window.addEventListener('error', event => reportClientError('onerror', event.error));
        window.addEventListener('unhandledrejection', event => reportClientError('unhandledrejection', event.reason));
    } catch {
        // The app can still start if the browser refuses listener registration.
    }
}

installClientErrorReporter();
