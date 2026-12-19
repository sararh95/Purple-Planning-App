import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { Subscription } from '../src/types';
import { subscriptionStateOn } from '../src/utils/subscriptionStatus';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const today = '2026-12-10';
const oldEnd = '2026-12-05';
const later = '2026-12-20';
const staleMessage = 'This subscription changed while you were editing, so reopen Edit and try again.';
const openCancellation = { startDate: oldEnd, reason: 'cancelled' } as const;
const openPause = { startDate: '2026-12-08', reason: 'paused' } as const;

test.use({ locale: 'en-US' });

function fixture(id: string, name: string, fields: Partial<Subscription> = {}): Subscription {
    return {
        id, name, cost: 25, category: 'Entertainment', usage: 'Medium',
        logoBg: '#512080', logoColor: '#fff', logoText: 'TV', frequency: 'Monthly',
        renewalType: 'Automatic', startDate: '2026-12-01', renewalDate: '2026-12-25', ...fields,
    };
}

async function openSubscriptions(page: Page, request: APIRequestContext, tag: string, ...records: Subscription[]) {
    await page.clock.setFixedTime(new Date(2026, 11, 10, 12));
    await signUp(page, `subs-${tag}`);
    const store = await financeEmulator(page, request);
    for (const record of records) await store.set(`subscriptions/${record.id}`, record);
    await page.goto('/#/subscriptions');
    return store;
}

const row = (page: Page, name: string) => page.locator('div.group.rounded-2xl').filter({
    has: page.getByRole('heading', { name, exact: true }),
});
const button = (page: Page, name: string, action: string) => row(page, name).getByRole('button', { name: action, exact: true });
const editForm = (page: Page) => page.locator('form').filter({ has: page.getByRole('button', { name: 'Save Changes' }) });
const endDate = (page: Page) => editForm(page).locator('div.flex').filter({ has: page.getByRole('button', { name: 'Stop Today' }) }).locator('input[type=date]');
const editName = (page: Page) => editForm(page).locator('label', { hasText: /^Name$/ }).locator('xpath=following-sibling::input');
const figure = (page: Page, title: string) => page.getByText(title, { exact: true }).locator('../..').locator('div.text-4xl');

async function beginEdit(page: Page, name: string) {
    await row(page, name).getByTitle('Edit Subscription').click();
    await expect(editForm(page)).toBeVisible();
}

async function submitEdit(page: Page) {
    await editForm(page).getByRole('button', { name: 'Save Changes' }).click();
}

async function savedEdit(page: Page) {
    await submitEdit(page);
    await expect(editForm(page)).toHaveCount(0);
}

async function lifecycle(page: Page, name: string, action: 'Pause' | 'Cancel') {
    await button(page, name, action).click();
    const dialog = page.getByRole('dialog', { name: `${action} subscription?` });
    await dialog.getByRole('button', { name: `${action} subscription`, exact: true }).click();
    await expect(dialog).toHaveCount(0);
}

async function figures(page: Page, monthly: string, count: string, annual?: string) {
    await expect(figure(page, 'Total Monthly Spend')).toHaveText(monthly);
    await expect(figure(page, 'Active Subscriptions')).toHaveText(count);
    if (annual !== undefined) await expect(page.getByText(/^Proj\. Annual:/)).toHaveText(`Proj. Annual: ${annual}`);
}

async function activeControls(page: Page, name: string) {
    await expect.soft(row(page, name).getByRole('heading', { name, exact: true })).toBeVisible();
    await expect.soft(button(page, name, 'Pause')).toBeVisible();
    await expect.soft(button(page, name, 'Cancel')).toBeVisible();
    await expect.soft(button(page, name, 'Reactivate')).toHaveCount(0);
}

for (const cancelFromRow of [true, false]) {
    const label = cancelFromRow ? 'same-day row cancellation' : 'earlier End Date without history';
    test(`R3 clearing a ${label} preserves history and restores service`, async ({ page, request }, info) => {
        const id = cancelFromRow ? 'cancel-same-day' : 'cancel-old-date-only';
        const name = cancelFromRow ? 'Canopy TV' : 'Birch Radio';
        const cancellationDate = cancelFromRow ? today : oldEnd;
        const path = `subscriptions/${id}`;
        const store = await openSubscriptions(page, request, id, fixture(id, name, cancelFromRow ? {} : { endDate: cancellationDate }));
        if (cancelFromRow) await lifecycle(page, name, 'Cancel');
        await figures(page, '$0.00', '0');
        await beginEdit(page, name);
        await expect(endDate(page)).toHaveValue(cancellationDate);
        await endDate(page).fill('');
        const editedName = `${name} Renewed`;
        await editName(page).fill(editedName);
        await savedEdit(page);

        async function verify() {
            await expect(row(page, editedName)).toBeVisible();
            const saved = await store.get(path);
            expect.soft(saved).toMatchObject({ name: editedName, endDate: '' });
            expect.soft(saved.inactivePeriods, 'cancelled period keeps the original start and closes today').toEqual([
                { startDate: cancellationDate, endDate: today, reason: 'cancelled' },
            ]);
            expect.soft(subscriptionStateOn(saved, today), 'saved service today').toBe('active');
            if (!cancelFromRow) {
                expect.soft(subscriptionStateOn(saved, oldEnd)).toBe('cancelled');
                expect.soft(subscriptionStateOn(saved, '2026-12-09')).toBe('cancelled');
            }
            expect.soft(await button(page, editedName, 'Pause').isVisible(), 'Pause is available').toBe(true);
            expect.soft(await button(page, editedName, 'Cancel').isVisible(), 'Cancel is available').toBe(true);
            expect.soft(await button(page, editedName, 'Reactivate').count(), 'Reactivate is no longer offered').toBe(0);
            expect.soft(await figure(page, 'Total Monthly Spend').textContent()).toBe('$25.00');
            expect.soft(await figure(page, 'Active Subscriptions').textContent()).toBe('1');
        }
        await verify();
        await page.reload();
        await verify();
        if (info.errors.length === 0) await page.screenshot({ path: info.outputPath('reactivated-after-reload.png') });
    });
}

test('R4 includes a December start in the three estimates and keeps advice and savings current', async ({ page, request }, info) => {
    const store = await openSubscriptions(page, request, 'month-estimate', fixture('alder-music', 'Alder Music', { cost: 20, usage: 'Medium' }));
    async function checkCurrentOnlyFigures() {
        await expect(page.getByText('0 renewing this week', { exact: true })).toBeVisible();
        await expect(figure(page, 'Potential Savings')).toHaveText('$0.00');
        await expect(page.getByText('Save $0/year', { exact: true })).toBeVisible();
        const advice = page.getByRole('heading', { name: 'AI Insight: Hidden Savings Alert' }).locator('xpath=following-sibling::p');
        expect(await advice.textContent()).toBe('Great job! All your subscriptions seem to be well-utilized. Check back later for more insights.');
    }
    async function addScheduled(name: string, start: string) {
        await page.getByRole('button', { name: 'New Subscription' }).click();
        const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add Subscription' }) });
        await form.getByPlaceholder('e.g. Netflix, Spotify').fill(name);
        await form.getByPlaceholder('0.00').fill('15');
        await form.getByLabel('First tracked payment').fill(start);
        await form.locator('label', { hasText: /^Usage$/ }).locator('xpath=following-sibling::select').selectOption('Low');
        await form.getByRole('button', { name: 'Add Subscription' }).click();
        await expect(form).toHaveCount(0);
        await expect(row(page, name).getByText(`Starts ${start}`, { exact: true })).toBeVisible();
        const saved = (await store.list('subscriptions')).find(item => item.name === name);
        expect(saved).toMatchObject({ startDate: start, usage: 'Low' });
        expect(subscriptionStateOn(saved, today)).toBe('scheduled');
    }

    await figures(page, '$20.00', '1', '$240');
    await checkCurrentOnlyFigures();
    await addScheduled('Cedar Fitness', '2026-12-14');
    expect(await figure(page, 'Total Monthly Spend').textContent()).toBe('$35.00');
    await figures(page, '$35.00', '2', '$420');
    await checkCurrentOnlyFigures();
    await addScheduled('Maple Studio', '2027-01-01');
    await figures(page, '$35.00', '2', '$420');
    const month = page.getByRole('button', { name: 'Dec 2026', exact: true });
    await month.locator('xpath=following-sibling::button').click();
    await expect(page.getByRole('button', { name: 'Jan 2027', exact: true })).toBeVisible();
    await figures(page, '$35.00', '2', '$420');
    await page.screenshot({ path: info.outputPath('december-estimate-with-january-selected.png') });
});

test('R5 moving a row cancellation moves its interval, and clearing the moved date withdraws it', async ({ page, request }) => {
    const name = 'Elm News';
    const path = 'subscriptions/elm-news';
    const store = await openSubscriptions(page, request, 'move-cancel', fixture('elm-news', name));
    await lifecycle(page, name, 'Cancel');
    await beginEdit(page, name);
    await endDate(page).fill(later);
    await savedEdit(page);
    const moved = await store.get(path);
    expect(moved.endDate).toBe(later);
    expect(moved.inactivePeriods).toEqual([{ startDate: later, reason: 'cancelled' }]);
    expect(subscriptionStateOn(moved, today)).toBe('active');
    expect(subscriptionStateOn(moved, '2026-12-19')).toBe('active');
    expect(subscriptionStateOn(moved, later)).toBe('cancelled');
    await figures(page, '$25.00', '1');
    await activeControls(page, name);

    await beginEdit(page, name);
    await endDate(page).fill('');
    await savedEdit(page);
    const cleared = await store.get(path);
    expect(cleared).toMatchObject({ endDate: '', inactivePeriods: [] });
    expect(subscriptionStateOn(cleared, later)).toBe('active');
    await figures(page, '$25.00', '1');
    await activeControls(page, name);
});

for (const field of ['inactivePeriods', 'category'] as const) {
    test(`R6 refuses a stale Edit after another write to ${field}`, async ({ page, request }) => {
        const id = `stale-${field.toLowerCase()}`;
        const name = `Sage ${field} Radio`;
        const path = `subscriptions/${id}`;
        const store = await openSubscriptions(page, request, id, fixture(id, name, { endDate: oldEnd, inactivePeriods: [openCancellation] }));
        await beginEdit(page, name);
        await endDate(page).fill('');
        await editName(page).fill('Unsent draft');
        const before = await store.get(path);
        const secondWrite = field === 'category' ? { category: 'Utility' } : { inactivePeriods: [openCancellation, openPause] };
        await store.set(path, { ...before, ...secondWrite });
        const savedByOtherWriter = await store.get(path);
        expect(savedByOtherWriter).toEqual({ ...before, ...secondWrite });
        await submitEdit(page);
        await expect(page.getByText(/This subscription changed while you were editing|Subscription updated/)).toHaveText(staleMessage);
        await expect(editName(page)).toHaveValue('Unsent draft');
        await expect(endDate(page)).toHaveValue('');
        await expect(page.getByText('Subscription updated', { exact: true })).toHaveCount(0);
        expect(await store.get(path)).toEqual(savedByOtherWriter);
    });
}

const unrelatedCancellation = { startDate: '2026-12-27', reason: 'cancelled' } as const;
const separateOpenCancellation = { startDate: '2026-12-09', reason: 'cancelled' } as const;
const finishedPause = { startDate: '2026-12-02', endDate: '2026-12-03', reason: 'paused' } as const;
const shortCancellation = { ...openCancellation, endDate: '2026-12-07' };
const longCancellation = { ...openCancellation, endDate: '2026-12-12' };
const closedCancellation = { ...openCancellation, endDate: today };

test('MF-1 moving End Date twice and clearing it restores service on both moved dates', async ({ page, request }, info) => {
    const id = 'moved-twice-poplar';
    const name = 'Poplar Radio';
    const path = `subscriptions/${id}`;
    const lastEnd = '2026-12-25';
    const store = await openSubscriptions(page, request, id, fixture(id, name, { inactivePeriods: [finishedPause] }));

    await lifecycle(page, name, 'Cancel');
    await beginEdit(page, name);
    await expect(endDate(page)).toHaveValue(today);
    await endDate(page).fill(later);
    await savedEdit(page);
    const firstMove = await store.get(path);
    expect(firstMove.endDate).toBe(later);
    expect(firstMove.inactivePeriods).toEqual([finishedPause, { startDate: later, reason: 'cancelled' }]);
    expect(subscriptionStateOn(firstMove, today)).toBe('active');

    await beginEdit(page, name);
    await expect(endDate(page)).toHaveValue(later);
    await endDate(page).fill(lastEnd);
    await savedEdit(page);
    const secondMove = await store.get(path);
    expect(secondMove.endDate).toBe(lastEnd);
    expect.soft(secondMove.inactivePeriods, 'the open cancellation follows the second End Date').toEqual([
        finishedPause, { startDate: lastEnd, reason: 'cancelled' },
    ]);
    expect.soft(subscriptionStateOn(secondMove, later), 'service on the first moved date before clearing').toBe('active');
    expect(subscriptionStateOn(secondMove, lastEnd)).toBe('cancelled');

    await beginEdit(page, name);
    await expect(endDate(page)).toHaveValue(lastEnd);
    await endDate(page).fill('');
    await savedEdit(page);
    const cleared = await store.get(path);
    expect(cleared.endDate).toBe('');
    expect.soft(cleared.inactivePeriods, 'clearing keeps the unrelated pause and withdraws the moved cancellation').toEqual([finishedPause]);
    expect.soft(subscriptionStateOn(cleared, later), 'service on December 20 after clearing').toBe('active');
    expect.soft(subscriptionStateOn(cleared, lastEnd), 'service on December 25 after clearing').toBe('active');
    await page.reload();
    await activeControls(page, name);
    await figures(page, '$25.00', '1');
    if (info.errors.length === 0) await page.screenshot({ path: info.outputPath('cleared-after-two-moves.png') });
});

test('clearing End Date preserves pauses, unrelated future periods and closed history', async ({ page, request }) => {
    const cases = [
        { id: 'active-future', name: '1 Active with end', end: later, history: [unrelatedCancellation], want: [unrelatedCancellation], state: 'active' },
        { id: 'paused-future', name: '2 Paused with end', end: later, history: [openPause], want: [openPause], state: 'paused' },
        { id: 'paused-old', name: '3 Paused with elapsed end', end: oldEnd, history: [openPause], want: [openPause, closedCancellation], state: 'paused' },
        { id: 'cancelled-mixed', name: '4 Mixed periods', end: oldEnd, history: [finishedPause, openCancellation, unrelatedCancellation], want: [finishedPause, closedCancellation, unrelatedCancellation], state: 'active' },
        { id: 'cancelled-overlap', name: '5 Closed cancellation spans today', end: oldEnd, history: [longCancellation], want: [longCancellation], state: 'cancelled' },
        { id: 'cancelled-short', name: '6 Closed cancellation ends early', end: oldEnd, history: [shortCancellation], want: [shortCancellation, closedCancellation], state: 'active' },
        { id: 'scheduled-clear', name: '7 Future first payment', end: oldEnd, start: later, history: [openCancellation], want: [closedCancellation], state: 'scheduled' },
        { id: 'cancelled-separate', name: '8 Separate ongoing cancellation', end: oldEnd, history: [openCancellation, separateOpenCancellation], want: [closedCancellation, separateOpenCancellation], state: 'cancelled' },
    ] as const;
    const records = cases.map(item => fixture(item.id, item.name, {
        endDate: item.end, inactivePeriods: [...item.history], ...('start' in item ? { startDate: item.start } : {}),
    }));
    const store = await openSubscriptions(page, request, 'preserve-history', ...records);
    for (const item of cases) {
        await test.step(item.name, async () => {
            await beginEdit(page, item.name);
            await endDate(page).fill('');
            await savedEdit(page);
            const saved = await store.get(`subscriptions/${item.id}`);
            expect(saved.endDate).toBe('');
            expect(saved.inactivePeriods).toEqual(item.want);
            expect(subscriptionStateOn(saved, today)).toBe(item.state);
            if (item.want.some(period => period.startDate === unrelatedCancellation.startDate)) {
                expect(subscriptionStateOn(saved, unrelatedCancellation.startDate)).toBe('cancelled');
            }
        });
    }
});

test('editing an unchanged empty End Date preserves legacy history and the row can still reactivate', async ({ page, request }) => {
    const path = 'subscriptions/legacy-hazel';
    const store = await openSubscriptions(page, request, 'legacy-hazel', fixture('legacy-hazel', 'Hazel TV', {
        endDate: '', inactivePeriods: [openCancellation],
    }));
    await beginEdit(page, 'Hazel TV');
    await expect(endDate(page)).toHaveValue('');
    await editName(page).fill('Hazel TV Renamed');
    await savedEdit(page);
    expect(await store.get(path)).toMatchObject({ name: 'Hazel TV Renamed', endDate: '', inactivePeriods: [openCancellation] });
    await button(page, 'Hazel TV Renamed', 'Reactivate').click();
    await activeControls(page, 'Hazel TV Renamed');
    expect(await store.get(path)).toMatchObject({ endDate: '', inactivePeriods: [closedCancellation] });
});

test('a refused blank name keeps the draft and the saved cancellation', async ({ page, request }) => {
    const path = 'subscriptions/invalid-ash';
    const store = await openSubscriptions(page, request, 'invalid-ash', fixture('invalid-ash', 'Ash Movies', {
        endDate: oldEnd, inactivePeriods: [openCancellation],
    }));
    const before = await store.get(path);
    await beginEdit(page, 'Ash Movies');
    await endDate(page).fill('');
    await editName(page).fill('');
    await submitEdit(page);
    await expect(page.getByText(/Subscription name is required/)).toBeVisible();
    await expect(editName(page)).toHaveValue('');
    await expect(endDate(page)).toHaveValue('');
    await expect(page.getByText('Subscription updated', { exact: true })).toHaveCount(0);
    expect(await store.get(path)).toEqual(before);
});

test('Stop Today and manual dates keep the existing exclusive end rule', async ({ page, request }) => {
    const cases = [
        { id: 'stop-button', name: 'Button end', end: today },
        { id: 'past-end', name: 'Past end', end: oldEnd },
        { id: 'today-end', name: 'Today end', end: today },
        { id: 'future-end', name: 'Future end', end: later },
    ];
    const store = await openSubscriptions(page, request, 'set-dates', ...cases.map(item => fixture(item.id, item.name, { inactivePeriods: [finishedPause] })));
    for (const item of cases) {
        await beginEdit(page, item.name);
        if (item.id === 'stop-button') await editForm(page).getByRole('button', { name: 'Stop Today' }).click();
        else await endDate(page).fill(item.end);
        await savedEdit(page);
        const saved = await store.get(`subscriptions/${item.id}`);
        expect(saved).toMatchObject({ endDate: item.end, inactivePeriods: [finishedPause] });
        expect(subscriptionStateOn(saved, today)).toBe(item.end === later ? 'active' : 'cancelled');
        expect(subscriptionStateOn(saved, item.end)).toBe('cancelled');
        if (item.end === later) expect(subscriptionStateOn(saved, '2026-12-19')).toBe('active');
    }
});

test('the row buttons keep separate pause and cancellation history', async ({ page, request }) => {
    const name = 'Willow Sports';
    const path = 'subscriptions/willow-sports';
    const store = await openSubscriptions(page, request, 'willow-actions', fixture('willow-sports', name));
    const pause = { startDate: today, reason: 'paused' };
    const cancel = { startDate: today, reason: 'cancelled' };
    const closedPause = { ...pause, endDate: today };
    await lifecycle(page, name, 'Pause');
    await expect(button(page, name, 'Resume')).toBeVisible();
    expect(await store.get(path)).toMatchObject({ inactivePeriods: [pause] });
    await button(page, name, 'Resume').click();
    await activeControls(page, name);
    expect(await store.get(path)).toMatchObject({ endDate: '', inactivePeriods: [closedPause] });
    await lifecycle(page, name, 'Cancel');
    await expect(button(page, name, 'Reactivate')).toBeVisible();
    expect(await store.get(path)).toMatchObject({ endDate: today, inactivePeriods: [closedPause, cancel] });
    await button(page, name, 'Reactivate').click();
    await activeControls(page, name);
    expect(await store.get(path)).toMatchObject({ endDate: '', inactivePeriods: [closedPause, { ...cancel, endDate: today }] });
});

test('monthly tiles normalize weekly and yearly charges with full precision for the annual figure', async ({ page, request }) => {
    const store = await openSubscriptions(page, request, 'normalize-cost',
        fixture('spruce-weekly', 'Spruce Weekly', { cost: 15, frequency: 'Weekly' }),
        fixture('larch-yearly', 'Larch Yearly', { cost: 120, frequency: 'Yearly' }),
    );
    await figures(page, '$75.00', '2', '$900');
    const path = 'subscriptions/spruce-weekly';
    await store.set(path, { ...(await store.get(path)), cost: 10 });
    await figures(page, '$53.33', '2', '$640');
});
