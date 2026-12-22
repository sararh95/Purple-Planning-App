import { expect, test, type Page, type Request, type Response, type Route } from '@playwright/test';
import { createEmulatorAccount } from './helpers/finance-emulator';

const RESET_ROUTE_PATTERN = /\/accounts:sendOobCode(\?|$)/;
const TEST_PASSWORD = 'reset-test-pw-123';

const RETRY_ERROR = 'Could not request a password reset. Please try again.';
const CONDITIONAL_CONFIRMATION = 'If an account exists for that email, a reset link is on its way.';
const OLD_CONFIRMATION = 'Password reset email sent. Check your inbox!';
const EMPTY_EMAIL_GUIDANCE = 'Enter your email above first';
const INVALID_EMAIL_ERROR = 'Invalid email address';

type ToastKind = 'success' | 'error' | 'other';

interface RenderedToast {
    text: string;
    kind: ToastKind;
    iconVisible: boolean;
}

const uniqueEmail = (prefix: string) =>
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

function isLocalAuthResetPost(request: Request, expectedEmail?: string): boolean {
    if (request.method() !== 'POST') return false;
    let url: URL;
    try {
        url = new URL(request.url());
    } catch {
        return false;
    }
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '9099') {
        return false;
    }
    if (!url.pathname.endsWith('/accounts:sendOobCode')) {
        return false;
    }
    let body: unknown;
    try {
        body = request.postDataJSON();
    } catch {
        return false;
    }
    if (!body || typeof body !== 'object') return false;
    const payload = body as Record<string, unknown>;
    if (payload.requestType !== 'PASSWORD_RESET') return false;
    if (expectedEmail !== undefined) {
        return payload.email === expectedEmail;
    }
    return true;
}

async function openSignedOutScreen(page: Page) {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
    await expect(page.getByPlaceholder('name@example.com')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Forgot Password?' })).toBeVisible();
}

async function waitForBrowserRender(page: Page) {
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            })
    );
}

async function fulfillFirebaseError(page: Page, route: Route, firebaseErrorMessage: string) {
    const origin = route.request().headers()['origin'] || new URL(page.url()).origin;
    await route.fulfill({
        status: 400,
        contentType: 'application/json',
        headers: {
            'access-control-allow-origin': origin,
            vary: 'Origin',
        },
        body: JSON.stringify({
            error: {
                code: 400,
                message: firebaseErrorMessage,
            },
        }),
    });
}

function startResetResponseObserver(page: Page, email: string) {
    let onRequestFailed: ((request: Request) => void) | undefined;
    const responsePromise = page.waitForResponse((response) =>
        isLocalAuthResetPost(response.request(), email)
    );
    const failurePromise = new Promise<never>((_, reject) => {
        onRequestFailed = (request: Request) => {
            if (isLocalAuthResetPost(request, email)) {
                reject(
                    new Error(
                        `Reset request failed without an HTTP response: ${request.failure()?.errorText ?? 'unknown error'}`
                    )
                );
            }
        };
        page.on('requestfailed', onRequestFailed);
    });
    // Prevent unhandled rejections if the other race branch wins first.
    failurePromise.catch(() => {});
    responsePromise.catch(() => {});

    return {
        async wait(): Promise<Response> {
            try {
                const response = await Promise.race([responsePromise, failurePromise]);
                expect(await response.finished()).toBeNull();
                return response;
            } finally {
                if (onRequestFailed) {
                    page.off('requestfailed', onRequestFailed);
                }
            }
        },
    };
}

async function readVisibleToasts(page: Page): Promise<RenderedToast[]> {
    return page.evaluate(() => {
        const statuses = Array.from(document.querySelectorAll('[role="status"]'));
        return statuses
            .map((statusEl) => {
                const bar = statusEl.parentElement;
                if (!bar) return null;
                const barRect = bar.getBoundingClientRect();
                const barStyle = getComputedStyle(bar);
                if (
                    barRect.width === 0 ||
                    barRect.height === 0 ||
                    barStyle.display === 'none' ||
                    barStyle.visibility === 'hidden' ||
                    parseFloat(barStyle.opacity) === 0
                ) {
                    return null;
                }

                let kind: 'success' | 'error' | 'other' = 'other';
                let iconVisible = false;

                for (const el of Array.from(bar.querySelectorAll('*'))) {
                    if (el === statusEl || statusEl.contains(el)) continue;
                    const before = getComputedStyle(el, '::before');
                    const after = getComputedStyle(el, '::after');
                    const hasBefore = before.content !== 'none' && before.content !== '';
                    const hasAfter = after.content !== 'none' && after.content !== '';
                    const afterRightBorder = parseFloat(after.borderRightWidth) || 0;
                    const afterBottomBorder = parseFloat(after.borderBottomWidth) || 0;

                    // react-hot-toast CheckmarkIcon draws an L-shaped ::after border with no ::before;
                    // ErrorIcon draws crossed ::before and ::after filled bars with zero border width.
                    const isCheckmark =
                        !hasBefore &&
                        hasAfter &&
                        after.borderRightStyle === 'solid' &&
                        after.borderBottomStyle === 'solid' &&
                        afterRightBorder > 0 &&
                        afterBottomBorder > 0;
                    const isError =
                        hasBefore &&
                        hasAfter &&
                        afterRightBorder === 0 &&
                        afterBottomBorder === 0;

                    if (isCheckmark) {
                        kind = 'success';
                        const rect = el.getBoundingClientRect();
                        iconVisible =
                            rect.width > 0 &&
                            rect.height > 0 &&
                            parseFloat(getComputedStyle(el).opacity) > 0;
                        break;
                    }
                    if (isError) {
                        kind = 'error';
                        const rect = el.getBoundingClientRect();
                        iconVisible =
                            rect.width > 0 &&
                            rect.height > 0 &&
                            parseFloat(getComputedStyle(el).opacity) > 0;
                        break;
                    }
                }

                return {
                    text: (statusEl.textContent ?? '').trim(),
                    kind,
                    iconVisible,
                };
            })
            .filter(
                (t): t is { text: string; kind: 'success' | 'error' | 'other'; iconVisible: boolean } =>
                    t !== null
            );
    });
}

async function waitForSettledToasts(page: Page): Promise<RenderedToast[]> {
    let latest: RenderedToast[] = [];
    await expect
        .poll(
            async () => {
                latest = await readVisibleToasts(page);
                return latest.length > 0 && latest.every((t) => t.kind === 'other' || t.iconVisible);
            },
            { timeout: 10000, intervals: [50, 100, 100, 150, 250] }
        )
        .toBe(true);
    return latest;
}

async function assertNoResetFeedbackPending(page: Page) {
    await expect(page.getByText(CONDITIONAL_CONFIRMATION, { exact: true })).toHaveCount(0);
    await expect(page.getByText(OLD_CONFIRMATION, { exact: true })).toHaveCount(0);
    await expect(page.getByText(RETRY_ERROR, { exact: true })).toHaveCount(0);
}

async function expectOnlyRetryErrorToast(page: Page) {
    const toasts = await waitForSettledToasts(page);
    expect(toasts).toEqual([
        {
            text: RETRY_ERROR,
            kind: 'error',
            iconVisible: true,
        },
    ]);
    await expect(page.getByText(CONDITIONAL_CONFIRMATION)).toHaveCount(0);
    await expect(page.getByText(OLD_CONFIRMATION)).toHaveCount(0);
}

async function expectOnlyConditionalSuccessToast(page: Page) {
    const toasts = await waitForSettledToasts(page);
    expect(toasts).toEqual([
        {
            text: CONDITIONAL_CONFIRMATION,
            kind: 'success',
            iconVisible: true,
        },
    ]);
    expect(toasts.filter((t) => t.kind === 'error')).toHaveLength(0);
    // While the confirmation is visible, assert the old confirmation and error toasts are absent.
    await expect(page.getByRole('status')).toHaveCount(1);
    await expect(page.getByText(OLD_CONFIRMATION)).toHaveCount(0);
    await expect(page.getByText(RETRY_ERROR)).toHaveCount(0);
}

test.describe('Forgot Password?', () => {
    test('R1: shows retry error and no confirmation after a network failure', async ({ page }) => {
        const email = uniqueEmail('reset-offline');
        await openSignedOutScreen(page);

        let markIntercepted!: () => void;
        const interceptedPromise = new Promise<void>((resolve) => {
            markIntercepted = resolve;
        });
        let releaseRoute!: () => void;
        const releasePromise = new Promise<void>((resolve) => {
            releaseRoute = resolve;
        });

        let matchingResponseSeen = false;
        const onResponse = (response: Response) => {
            if (isLocalAuthResetPost(response.request(), email)) {
                matchingResponseSeen = true;
            }
        };
        page.on('response', onResponse);

        try {
            await page.route(RESET_ROUTE_PATTERN, async (route) => {
                if (!isLocalAuthResetPost(route.request(), email)) {
                    await route.continue();
                    return;
                }
                markIntercepted();
                await releasePromise;
                await route.abort('failed');
            });

            const failedRequestPromise = page.waitForEvent('requestfailed', (request) =>
                isLocalAuthResetPost(request, email)
            );
            failedRequestPromise.catch(() => {});

            await page.getByPlaceholder('name@example.com').fill(email);
            await page.getByRole('button', { name: 'Forgot Password?' }).click();

            await interceptedPromise;
            try {
                await waitForBrowserRender(page);
                await assertNoResetFeedbackPending(page);
            } finally {
                releaseRoute();
            }

            const failedRequest = await failedRequestPromise;
            expect(failedRequest.failure()?.errorText).toBeTruthy();
            expect(await failedRequest.response()).toBeNull();
            expect(matchingResponseSeen).toBe(false);

            await expectOnlyRetryErrorToast(page);
        } finally {
            page.off('response', onResponse);
        }
    });

    test('R2: shows retry error and no confirmation after TOO_MANY_ATTEMPTS_TRY_LATER', async ({
        page,
    }) => {
        const email = uniqueEmail('reset-rate-limit');
        await openSignedOutScreen(page);

        await page.route(RESET_ROUTE_PATTERN, async (route) => {
            if (!isLocalAuthResetPost(route.request(), email)) {
                await route.continue();
                return;
            }
            await fulfillFirebaseError(page, route, 'TOO_MANY_ATTEMPTS_TRY_LATER');
        });

        const responseObserver = startResetResponseObserver(page, email);

        await page.getByPlaceholder('name@example.com').fill(email);
        await page.getByRole('button', { name: 'Forgot Password?' }).click();

        const response = await responseObserver.wait();
        expect(response.status()).toBe(400);
        const body = await response.json();
        expect(body).toEqual({
            error: {
                code: 400,
                message: 'TOO_MANY_ATTEMPTS_TRY_LATER',
            },
        });

        await expectOnlyRetryErrorToast(page);
    });

    test('R3: shows conditional confirmation as the only visible toast for a registered account', async ({
        page,
    }) => {
        const email = uniqueEmail('reset-registered');
        await openSignedOutScreen(page);
        await createEmulatorAccount(page, email, TEST_PASSWORD);

        let markIntercepted!: () => void;
        const interceptedPromise = new Promise<void>((resolve) => {
            markIntercepted = resolve;
        });
        let releaseRoute!: () => void;
        const releasePromise = new Promise<void>((resolve) => {
            releaseRoute = resolve;
        });

        await page.route(RESET_ROUTE_PATTERN, async (route) => {
            if (!isLocalAuthResetPost(route.request(), email)) {
                await route.continue();
                return;
            }
            markIntercepted();
            await releasePromise;
            await route.continue();
        });

        const responseObserver = startResetResponseObserver(page, email);

        await page.getByPlaceholder('name@example.com').fill(email);
        await page.getByRole('button', { name: 'Forgot Password?' }).click();

        await interceptedPromise;
        try {
            await waitForBrowserRender(page);
            await assertNoResetFeedbackPending(page);
        } finally {
            releaseRoute();
        }

        const response = await responseObserver.wait();
        expect(response.status()).toBeGreaterThanOrEqual(200);
        expect(response.status()).toBeLessThan(300);

        await expectOnlyConditionalSuccessToast(page);
    });

    test('G1: empty email shows guidance and sends no PASSWORD_RESET request', async ({ page }) => {
        await openSignedOutScreen(page);

        let resetRequestCount = 0;
        const onRequest = (request: Request) => {
            if (isLocalAuthResetPost(request)) {
                resetRequestCount += 1;
            }
        };
        page.on('request', onRequest);

        try {
            await expect(page.getByPlaceholder('name@example.com')).toHaveValue('');
            await page.getByRole('button', { name: 'Forgot Password?' }).click();

            const toasts = await waitForSettledToasts(page);
            expect(toasts).toEqual([
                {
                    text: EMPTY_EMAIL_GUIDANCE,
                    kind: 'error',
                    iconVisible: true,
                },
            ]);
            await waitForBrowserRender(page);
            expect(resetRequestCount).toBe(0);
            await expect(page.getByText(CONDITIONAL_CONFIRMATION)).toHaveCount(0);
            await expect(page.getByText(OLD_CONFIRMATION)).toHaveCount(0);
        } finally {
            page.off('request', onRequest);
        }
    });

    test('G1: malformed email shows invalid-email error and neither reset confirmation', async ({
        page,
    }) => {
        await openSignedOutScreen(page);
        // The Auth emulator treats an unregistered malformed address as unknown; answer as production does.
        await page.route(RESET_ROUTE_PATTERN, async (route) => {
            if (!isLocalAuthResetPost(route.request(), 'not-an-email')) { await route.continue(); return; }
            await fulfillFirebaseError(page, route, 'INVALID_EMAIL');
        });

        await page.getByPlaceholder('name@example.com').fill('not-an-email');
        await page.getByRole('button', { name: 'Forgot Password?' }).click();

        const toasts = await waitForSettledToasts(page);
        expect(toasts).toEqual([
            {
                text: INVALID_EMAIL_ERROR,
                kind: 'error',
                iconVisible: true,
            },
        ]);
        await expect(page.getByText(CONDITIONAL_CONFIRMATION)).toHaveCount(0);
        await expect(page.getByText(OLD_CONFIRMATION)).toHaveCount(0);
    });

    test('G2: keeps email and lets the person retry successfully after a failed request', async ({
        page,
    }) => {
        const email = uniqueEmail('reset-retry');
        await openSignedOutScreen(page);
        await createEmulatorAccount(page, email, TEST_PASSWORD);

        const emailInput = page.getByPlaceholder('name@example.com');
        const forgotButton = page.getByRole('button', { name: 'Forgot Password?' });

        const abortResetRoute = async (route: Route) => {
            if (!isLocalAuthResetPost(route.request(), email)) {
                await route.continue();
                return;
            }
            await route.abort('failed');
        };
        await page.route(RESET_ROUTE_PATTERN, abortResetRoute);

        const failedRequestPromise = page.waitForEvent('requestfailed', (request) =>
            isLocalAuthResetPost(request, email)
        );
        failedRequestPromise.catch(() => {});

        await emailInput.fill(email);
        await forgotButton.click();

        const failedRequest = await failedRequestPromise;
        expect(await failedRequest.response()).toBeNull();

        const firstToasts = await waitForSettledToasts(page);
        expect(firstToasts).toHaveLength(1);
        expect([RETRY_ERROR, CONDITIONAL_CONFIRMATION]).toContain(firstToasts[0].text);

        await expect(emailInput).toHaveValue(email);
        await expect(forgotButton).toBeVisible();
        await expect(forgotButton).toBeEnabled();
        await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
        expect(page.url()).not.toContain('#/dashboard');

        // Let the first toast clear naturally, then restore routing and retry without retyping.
        await expect(page.getByRole('status')).toHaveCount(0, { timeout: 15000 });
        await page.unroute(RESET_ROUTE_PATTERN, abortResetRoute);

        const secondRequestPromise = page.waitForRequest((request) =>
            isLocalAuthResetPost(request, email)
        );
        secondRequestPromise.catch(() => {});
        const secondResponseObserver = startResetResponseObserver(page, email);

        await forgotButton.click();

        const secondRequest = await secondRequestPromise;
        expect(secondRequest).not.toBe(failedRequest);

        const secondResponse = await secondResponseObserver.wait();
        expect(secondResponse.status()).toBeGreaterThanOrEqual(200);
        expect(secondResponse.status()).toBeLessThan(300);

        const retryToasts = await waitForSettledToasts(page);
        expect(retryToasts).toHaveLength(1);
        expect([CONDITIONAL_CONFIRMATION, OLD_CONFIRMATION]).toContain(retryToasts[0].text);
        expect(retryToasts[0].kind).toBe('success');
        expect(retryToasts[0].iconVisible).toBe(true);
        await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
    });

    test('G3: shows conditional confirmation as the only visible toast for EMAIL_NOT_FOUND', async ({
        page,
    }) => {
        const email = uniqueEmail('reset-unregistered');
        await openSignedOutScreen(page);

        await page.route(RESET_ROUTE_PATTERN, async (route) => {
            if (!isLocalAuthResetPost(route.request(), email)) {
                await route.continue();
                return;
            }
            await fulfillFirebaseError(page, route, 'EMAIL_NOT_FOUND');
        });

        const responseObserver = startResetResponseObserver(page, email);

        await page.getByPlaceholder('name@example.com').fill(email);
        await page.getByRole('button', { name: 'Forgot Password?' }).click();

        const response = await responseObserver.wait();
        expect(response.status()).toBe(400);
        const body = await response.json();
        expect(body).toEqual({
            error: {
                code: 400,
                message: 'EMAIL_NOT_FOUND',
            },
        });

        await expectOnlyConditionalSuccessToast(page);
    });
});
