import { expect, Page, APIRequestContext } from '@playwright/test';

/** Create a verified fixture before signing in through the app. */
export async function createEmulatorAccount(page: Page, email: string, password: string) {
    const app = await page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        return {
            project: auth.app.options.projectId,
            host: location.hostname,
            authHost: auth.emulatorConfig?.host,
            authPort: auth.emulatorConfig?.port,
        };
    });
    expect(app.project).toBe('demo-purple-planning');
    expect(['localhost', '127.0.0.1']).toContain(app.host);
    expect(['localhost', '127.0.0.1']).toContain(app.authHost);
    expect(app.authPort).toBe(9099);
    const endpoint = `http://${app.authHost}:${app.authPort}/identitytoolkit.googleapis.com/v1/projects/${app.project}/accounts`;
    const response = await page.request.post(endpoint, {
        maxRedirects: 0,
        headers: { Authorization: 'Bearer owner' },
        data: { email, password, emailVerified: true },
    });
    expect(response.ok(), 'Auth emulator must create the verified test account').toBe(true);
    return response;
}

function encode(value: any): any {
    if (value === null) return { nullValue: null };
    if (typeof value === 'string') return { stringValue: value };
    if (typeof value === 'number') return { doubleValue: value };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)])) } };
}
function decode(value: any): any {
    if ('stringValue' in value) return value.stringValue;
    if ('integerValue' in value || 'doubleValue' in value) return Number(value.integerValue ?? value.doubleValue);
    if ('booleanValue' in value) return value.booleanValue;
    if ('arrayValue' in value) return (value.arrayValue.values || []).map(decode);
    if ('mapValue' in value) return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([k, v]) => [k, decode(v)]));
    return null;
}

/** Synthetic fixtures only; verify the running browser app before any Admin REST write. */
export async function financeEmulator(page: Page, request: APIRequestContext) {
    const app = await page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        return { uid: auth.currentUser?.uid, project: auth.app.options.projectId, host: location.hostname, authHost: auth.emulatorConfig?.host };
    });
    expect(app.project).toBe('demo-purple-planning');
    expect(['localhost', '127.0.0.1']).toContain(app.host);
    expect(['localhost', '127.0.0.1']).toContain(app.authHost);
    expect(app.uid).toBeTruthy();
    const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
    expect(host).toMatch(/^(localhost|127\.0\.0\.1):\d+$/);
    const base = `http://${host}/v1/projects/${app.project}/databases/(default)/documents/users/${app.uid}`;
    const headers = { Authorization: 'Bearer owner' };
    return {
        uid: app.uid!,
        async blockTransactionWrites(clearing: boolean) {
            const path = `http://${host}/v1/projects/${app.project}/databases/(default)/documents/_accountLifecycle/${app.uid}`;
            expect((await request.patch(path, { headers, data: { fields: { clearing: { booleanValue: clearing } } } })).ok()).toBe(true);
        },
        async set(path: string, data: any) {
            const fields = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)]));
            expect((await request.patch(`${base}/${path.split('/').map(encodeURIComponent).join('/')}`, { headers, data: { fields } })).ok()).toBe(true);
        },
        async remove(path: string) {
            expect((await request.delete(`${base}/${path.split('/').map(encodeURIComponent).join('/')}`, { headers })).ok()).toBe(true);
        },
        async get(path: string) {
            const response = await request.get(`${base}/${path.split('/').map(encodeURIComponent).join('/')}`, { headers });
            if (response.status() === 404) return null;
            expect(response.ok()).toBe(true);
            return decode({ mapValue: { fields: (await response.json()).fields || {} } });
        },
        async list(collection: string): Promise<any[]> {
            const response = await request.get(`${base}/${collection}`, { headers });
            expect(response.ok()).toBe(true);
            return ((await response.json()).documents || []).map((d: any) => ({ ...decode({ mapValue: { fields: d.fields || {} } }), id: d.name.split('/').pop() }));
        }
    };
}
