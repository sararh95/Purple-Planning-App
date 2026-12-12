import { test, expect, Page, APIRequestContext } from '@playwright/test';

/**
 * Guards the compound-mutation fix — the most severe defect in the
 * live-defects change set.
 *
 * `addTransaction` refuses writes into a finalized month, but it used to return
 * `void`. Callers therefore had nothing to check and mutated the OTHER half of
 * the operation regardless: `logIncome` advanced the income source's
 * `lastReceived` for income that was never recorded, and `payInvoice` marked an
 * invoice paid with no matching transaction. The UI compounded it by showing
 * "Income logged successfully" on top of the rejection.
 *
 * These tests pin all three halves: the rejection is surfaced, no transaction is
 * written, and the source document is left untouched.
 *
 * `contributeToGoal` and `contributeToFund` were guarded the same way and used to
 * be named here as untestable. They were DELETED in the BL-O17 sweep: they had no
 * caller anywhere in `src/`, and the live sinking-fund UI takes the opposite model
 * on purpose (it earmarks money inside existing accounts and writes no
 * transaction), so wiring them in would have made a contribution both earmark and
 * spend the same money. If a "log a contribution" flow is ever built, it needs the
 * closed-month guard these tests pin for the other three paths.
 */

const PROJECT = 'demo-purple-planning';
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099'}/identitytoolkit.googleapis.com/v1`;
const FS = `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}/v1/projects/${PROJECT}/databases/(default)/documents`;
const PASSWORD = 'closed-month-pw-123';

/** Firestore REST needs this to bypass security rules in the emulator. */
const OWNER = { Authorization: 'Bearer owner' };

const currentMonthId = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const todayLocal = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Creates the account out-of-band so we hold the uid before the UI ever loads. */
async function createAccount(request: APIRequestContext, email: string): Promise<string> {
    const res = await request.post(`${AUTH}/accounts:signUp?key=fake-api-key`, {
        data: { email, password: PASSWORD, returnSecureToken: true }
    });
    expect(res.ok()).toBeTruthy();
    return (await res.json()).localId;
}

/** Marks the current month finalized, which is what isMonthLocked() reads. */
async function finalizeCurrentMonth(request: APIRequestContext, uid: string) {
    const res = await request.patch(
        `${FS}/users/${uid}/monthlyClosures/${currentMonthId()}`,
        {
            headers: OWNER,
            data: {
                fields: {
                    id: { stringValue: currentMonthId() },
                    status: { stringValue: 'finalized' },
                    isClosed: { booleanValue: true },
                    dateClosed: { stringValue: new Date().toISOString() },
                    totalSpend: { doubleValue: 0 },
                    totalLimit: { doubleValue: 0 },
                    surplus: { doubleValue: 0 }
                }
            }
        }
    );
    expect(res.ok()).toBeTruthy();
}

async function listDocs(request: APIRequestContext, uid: string, collection: string) {
    const res = await request.get(`${FS}/users/${uid}/${collection}`, { headers: OWNER });
    if (!res.ok()) return [];
    return (await res.json()).documents ?? [];
}

async function logIn(page: Page, email: string) {
    await page.goto('/');
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
}

/** Adds an income source through the UI and returns its stored doc. */
async function createIncomeSource(page: Page, request: APIRequestContext, uid: string) {
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'Add Source', exact: true }).first().click();
    await page.waitForSelector('[role="dialog"]');
    await page.getByPlaceholder('e.g., Salary, Main Job').fill('Closed Month Co');
    await page.locator('[role="dialog"] input[type="number"]').first().fill('2500');
    await page.locator('[role="dialog"]').getByRole('button', { name: /Add Source|Save Changes/i }).last().click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    await expect
        .poll(async () => (await listDocs(request, uid, 'incomeSources')).length, { timeout: 15000 })
        .toBe(1);

    return (await listDocs(request, uid, 'incomeSources'))[0];
}

/** Seeds a subscription directly, so the test drives only the code under test. */
async function createSubscription(request: APIRequestContext, uid: string, renewalDate: string) {
    const id = 'sub-closed-month';
    const res = await request.patch(`${FS}/users/${uid}/subscriptions/${id}`, {
        headers: OWNER,
        data: {
            fields: {
                id: { stringValue: id },
                name: { stringValue: 'Streamly' },
                category: { stringValue: 'Entertainment' },
                cost: { doubleValue: 12 },
                logoColor: { stringValue: '#ffffff' },
                logoText: { stringValue: 'ST' },
                logoBg: { stringValue: '#9333ea' },
                usage: { stringValue: 'High' },
                renewalDate: { stringValue: renewalDate },
                renewalType: { stringValue: 'Automatic' },
                frequency: { stringValue: 'Monthly' }
            }
        }
    });
    expect(res.ok()).toBeTruthy();
    return id;
}

test('a finalized month does not advance a subscription renewal date', async ({ page, request }) => {
    test.setTimeout(180_000);

    // The regression: AddExpenseModal advanced renewalDate BEFORE saving the
    // expense. In a closed month the expense is refused but the subscription had
    // already moved on a month — so it read as paid, with no charge anywhere, and
    // the occurrence could never be logged again.
    const email = `sub-closed-${Date.now()}@example.com`;
    const uid = await createAccount(request, email);
    const renewalBefore = todayLocal();
    await createSubscription(request, uid, renewalBefore);

    await logIn(page, email);
    await finalizeCurrentMonth(request, uid);
    await page.reload();
    await page.waitForURL(/#\/(dashboard|expenses)/, { timeout: 30000 });
    await page.goto('/#/expenses');
    await page.waitForTimeout(2500);

    const txCountBefore = (await listDocs(request, uid, 'transactions')).length;

    // BL-O18: this used to accept a locked-month window.confirm before submitting.
    // That dialog is gone — it asked a question whose "yes" addTransaction ignored.
    // The submit now reaches the guard directly, which is what the assertions below
    // are about. A dialog appearing here again is a regression.

    await page.getByRole('button', { name: /Add Expense/i }).first().click();
    await page.waitForSelector('[role="dialog"]');
    await page.locator('[role="dialog"]').getByRole('button', { name: 'Subscription' }).click();
    await page.locator('[role="dialog"]').getByRole('button', { name: /Streamly/ }).click();
    await page.locator('[role="dialog"] input[type="number"]').first().fill('12');
    await page.locator('[role="dialog"]').getByRole('button', { name: 'Add Expense', exact: true }).click();

    // 1. The rejection is surfaced.
    await expect(page.getByText('Cannot add transaction to a closed month.')).toBeVisible({
        timeout: 10000
    });

    // 2. No transaction was written.
    await expect
        .poll(async () => (await listDocs(request, uid, 'transactions')).length, { timeout: 8000 })
        .toBe(txCountBefore);

    // 3. The guard: renewalDate did not move. This is what used to be written
    //    regardless, because it ran before the save rather than after it.
    await page.waitForTimeout(2000);
    const subs = await listDocs(request, uid, 'subscriptions');
    expect(subs[0]?.fields?.renewalDate?.stringValue).toBe(renewalBefore);
});

test('a finalized month rejects income and leaves the source untouched', async ({ page, request }) => {
    test.setTimeout(180_000);

    const email = `closed-${Date.now()}@example.com`;
    const uid = await createAccount(request, email);

    await logIn(page, email);
    const sourceBefore = await createIncomeSource(page, request, uid);
    const lastReceivedBefore = sourceBefore.fields?.lastReceived?.stringValue ?? null;

    const txCountBefore = (await listDocs(request, uid, 'transactions')).length;

    // Close the month the app is currently sitting in, then reload so the
    // context picks the closure up.
    await finalizeCurrentMonth(request, uid);
    await page.reload();
    await page.waitForURL(/#\/(dashboard|income)/, { timeout: 30000 });
    await page.goto('/#/income');
    await page.waitForTimeout(2500);

    // The submit button raises a window.confirm when the month is locked
    // ("...Are you sure you want to proceed?"). Playwright dismisses dialogs by
    // default, which would stop the submit before it ever reaches the code under
    // test — so accept it deliberately. This is the worst case for the bug:
    // the user insists, the write is still refused, and the question is whether
    // the OTHER half gets written anyway.
    page.on('dialog', (d) => d.accept());

    // Attempt to log income dated inside the now-closed month.
    await page.getByRole('button', { name: /^Add Income$/i }).first().click();
    await page.waitForSelector('[role="dialog"]');
    // Pick the source, otherwise the modal takes its one-off-income branch and
    // never calls logIncome — which is the function under test.
    await page.locator('[role="dialog"]').getByRole('button', { name: /Closed Month Co/ }).click();
    await page.locator('[role="dialog"] input[type="number"]').first().fill('900');
    await page.locator('[role="dialog"]').getByRole('button', { name: 'Log Income', exact: true }).click();

    // 1. The rejection is surfaced…
    await expect(page.getByText('Cannot add transaction to a closed month.')).toBeVisible({
        timeout: 10000
    });

    // …and success is NOT claimed on top of it. Before the fix both toasts
    // appeared and the modal closed as though the income had been recorded.
    await expect(page.getByText('Income logged successfully')).toBeHidden();

    // 2. No transaction was written.
    await expect
        .poll(async () => (await listDocs(request, uid, 'transactions')).length, { timeout: 8000 })
        .toBe(txCountBefore);

    // 3. The regression guard: lastReceived did not advance. This is the half
    //    that used to be written even though no transaction existed.
    const sourceAfter = (await listDocs(request, uid, 'incomeSources'))[0];
    expect(sourceAfter.fields?.lastReceived?.stringValue ?? null).toBe(lastReceivedBefore);
});

test('an open month still records income normally', async ({ page, request }) => {
    test.setTimeout(180_000);

    // The mirror case — proves the guard rejects only what it should, and that
    // the tightened caller did not break the happy path.
    const email = `open-${Date.now()}@example.com`;
    const uid = await createAccount(request, email);

    await logIn(page, email);
    await createIncomeSource(page, request, uid);

    await page.getByRole('button', { name: /^Add Income$/i }).first().click();
    await page.waitForSelector('[role="dialog"]');
    await page.locator('[role="dialog"]').getByRole('button', { name: /Closed Month Co/ }).click();
    await page.locator('[role="dialog"] input[type="number"]').first().fill('750');
    await page.locator('[role="dialog"]').getByRole('button', { name: 'Log Income', exact: true }).click();

    await expect(page.getByText('Income logged successfully')).toBeVisible({ timeout: 10000 });

    await expect
        .poll(async () => (await listDocs(request, uid, 'transactions')).length, { timeout: 15000 })
        .toBe(1);

    // Poll: the fix writes the transaction FIRST and the source second, so the
    // source update lands slightly after the transaction appears.
    await expect
        .poll(
            async () => {
                const s = (await listDocs(request, uid, 'incomeSources'))[0];
                return s?.fields?.lastReceived?.stringValue ?? null;
            },
            { timeout: 15000 }
        )
        .toBe(todayLocal());
});
