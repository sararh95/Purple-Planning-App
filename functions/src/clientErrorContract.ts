export const CLIENT_ERROR_SOURCES = ['boundary', 'onerror', 'unhandledrejection'] as const;

export const CLIENT_ERROR_CODES = [
    'render_crash', 'uncaught_error', 'unhandled_rejection', 'rejection_not_error',
    'chunk_load_failed', 'network_failed', 'firebase_permission_denied',
    'firebase_unavailable', 'firebase_other',
] as const;

export const CLIENT_ERROR_NAMES = [
    'Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError',
    'EvalError', 'AggregateError', 'FirebaseError', 'AbortError', 'Other',
] as const;

export const CLIENT_ERROR_ROUTES = [
    '/', '/privacy', '/terms', '/onboarding', '/dashboard', '/income', '/expenses',
    '/planning', '/budget', '/goals', '/micro-savings', '/debt', '/sinking-funds',
    '/subscriptions', '/import', '/settings', '/ai-hub', 'other',
] as const;

export const CLIENT_ERROR_FILE_PATTERN = /^assets\/[A-Za-z0-9_]{1,40}-[A-Za-z0-9_-]{8}\.js$/;
export const CLIENT_ERROR_MAX_FRAMES = 8;
export const CLIENT_ERROR_MAX_POSITION = 10_000_000;
export const CLIENT_ERROR_MAX_BYTES = 2_048;

export type ClientErrorFrame = { file: string; line: number; col: number };
export type ClientErrorReport = {
    source: typeof CLIENT_ERROR_SOURCES[number];
    code: typeof CLIENT_ERROR_CODES[number];
    name: typeof CLIENT_ERROR_NAMES[number];
    frames: ClientErrorFrame[];
    version: string;
    route: typeof CLIENT_ERROR_ROUTES[number];
};

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function hasKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
    return Object.keys(value).length === keys.length
        && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function token(value: unknown, choices: readonly string[]): boolean {
    return typeof value === 'string' && choices.includes(value);
}

function position(value: unknown): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= CLIENT_ERROR_MAX_POSITION;
}

export function isClientErrorFrame(value: unknown): value is ClientErrorFrame {
    return record(value) && hasKeys(value, ['file', 'line', 'col'])
        && typeof value.file === 'string'
        && CLIENT_ERROR_FILE_PATTERN.exec(value.file)?.[0] === value.file
        && position(value.line) && position(value.col);
}

export function isClientErrorReport(value: unknown, allowDev: boolean): value is ClientErrorReport {
    return record(value)
        && hasKeys(value, ['source', 'code', 'name', 'frames', 'version', 'route'])
        && token(value.source, CLIENT_ERROR_SOURCES)
        && token(value.code, CLIENT_ERROR_CODES)
        && token(value.name, CLIENT_ERROR_NAMES)
        && Array.isArray(value.frames)
        && value.frames.length <= CLIENT_ERROR_MAX_FRAMES
        && value.frames.every(isClientErrorFrame)
        && typeof value.version === 'string'
        && ((allowDev && value.version === 'dev') || (value.version.length === 40 && /^[0-9a-f]{40}$/.test(value.version)))
        && token(value.route, CLIENT_ERROR_ROUTES);
}
