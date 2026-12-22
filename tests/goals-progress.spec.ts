import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test.use({ colorScheme: 'light', timezoneId: 'America/Los_Angeles' });

const routes = ['goals', 'planning', 'sinking-funds'] as const;
type Route = typeof routes[number];
type GoalAmounts = { savedAmount: number; targetAmount?: number; color?: string };
type Paint = { value: string; kind: 'class' | 'color' };

const utility = (name: string): Paint => ({ value: ['bg', name].join('-'), kind: 'class' });
const color = (value: string): Paint => ({ value, kind: 'color' });
const purpleSwatch = utility('purple-500');
const defaults: Record<Route, Paint> = {
    goals: color('#a855f7'),
    planning: color('var(--color-primary)'),
    'sinking-funds': purpleSwatch,
};
const tracks: Record<Route, Paint> = {
    goals: utility('primary/5'),
    planning: utility('[var(--color-surface-border)]'),
    'sinking-funds': utility('purple-100'),
};

async function seed(page: Page, request: APIRequestContext, label: string, amounts: readonly GoalAmounts[]) {
    await signUp(page, 'goal-progress');
    const data = await financeEmulator(page, request);
    const goals = amounts.map((amounts, i) => ({
        id: 'goal-0' + (i + 1),
        name: label + ' ' + (i + 1),
        monthlyContribution: 0,
        type: 'short-term',
        ...amounts,
    }));
    for (const goal of goals) await data.set('goals/' + goal.id, goal);
    return { data, goals };
}

function financialGoals(page: Page) {
    return page.getByRole('heading', { name: 'Financial Goals', exact: true }).locator('../../..');
}

function planningSinkingFunds(page: Page) {
    return page.getByRole('heading', { name: /Sinking Funds$/, level: 2 }).locator('../..');
}

function goalName(page: Page, route: Route, name: string) {
    if (route === 'planning') return financialGoals(page).getByText(name, { exact: true });
    const level = route === 'goals' ? 4 : 3;
    return page.getByRole('heading', { name, level, exact: true });
}

async function openRoute(page: Page, route: Route) {
    await page.goto('/#/' + route);
}

async function setLightTheme(page: Page, data: Awaited<ReturnType<typeof financeEmulator>>) {
    // Sign-in now opens Dashboard before saved data loads (BL-080): wait for the sidebar's theme button first.
    await expect(page.getByRole('button', { name: /^(Light|Dark) Mode$/ })).toBeVisible();
    const switchToLight = page.getByRole('button', { name: 'Light Mode', exact: true });
    if (await switchToLight.isVisible()) await switchToLight.click();
    await expect(page.getByRole('button', { name: 'Dark Mode', exact: true })).toBeVisible();
    await expect.poll(async () => (await data.get('settings/preferences'))?.theme).toBe('light');
    await expect(page.locator('html')).not.toHaveClass(/(?:^|\s)dark(?:\s|$)/);
}

function goalDisplay(page: Page, route: Route, name: string) {
    const label = goalName(page, route, name);
    if (route === 'planning') return label.locator('../..');
    return label.locator(route === 'goals' ? '../../../..' : '../../../../..');
}

async function barGeometry(fill: Locator) {
    return fill.evaluate(element => ({
        declared: element.style.width,
        fillWidth: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
        trackWidth: element.parentElement!.getBoundingClientRect().width,
    }));
}

async function computedPaint(locator: Locator, reference: Paint) {
    const { actual, expected, actualAlpha, expectedAlpha } = await locator.evaluate((element, { value, kind }) => {
        const swatch = document.createElement('div');
        if (kind === 'class') swatch.className = value;
        else swatch.style.backgroundColor = value;
        element.parentElement!.append(swatch);
        const actual = getComputedStyle(element).backgroundColor;
        const expected = getComputedStyle(swatch).backgroundColor;
        swatch.remove();

        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d')!;
        const alpha = (paint: string) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = paint;
            ctx.fillRect(0, 0, 1, 1);
            return ctx.getImageData(0, 0, 1, 1).data[3];
        };
        return { actual, expected, actualAlpha: alpha(actual), expectedAlpha: alpha(expected) };
    }, reference);
    expect.soft(expectedAlpha, 'Reference paint for ' + reference.value).toBeGreaterThan(0);
    expect.soft(actualAlpha, 'Rendered paint for ' + reference.value).toBeGreaterThan(0);
    expect.soft(actual, 'Computed background for ' + reference.value).toBe(expected);
}

async function checkHalfBar(card: Locator, route: Route, paint: Paint) {
    const track = card.locator('div.h-2.overflow-hidden');
    const fill = track.locator(':scope > div');
    const geometry = await barGeometry(fill);
    expect.soft(geometry.declared, 'Declared half fill').toBe('50%');
    expect.soft(geometry.fillWidth, 'Rendered fill width').toBeGreaterThan(0);
    expect.soft(geometry.height, 'Rendered fill height').toBeGreaterThan(0);
    expect.soft(geometry.fillWidth / geometry.trackWidth, 'Rendered half fill').toBeCloseTo(0.5, 2);
    await computedPaint(fill, paint);
    await computedPaint(track, tracks[route]);
    if (route === 'planning') await expect.soft(card.getByText('50%', { exact: true })).toBeVisible();
}

async function checkSegments(card: Locator, filled: number, paint = purpleSwatch) {
    await expect.soft(card.getByText(filled * 10 + '% Saved', { exact: true })).toBeVisible();
    const segments = card.locator('div.flex.gap-1.h-2 > div');
    await expect(segments).toHaveCount(10);
    for (const [i, segment] of (await segments.all()).entries()) {
        const box = await segment.boundingBox();
        expect.soft(box?.width ?? 0, 'Segment ' + (i + 1) + ' width').toBeGreaterThan(0);
        expect.soft(box?.height ?? 0, 'Segment ' + (i + 1) + ' height').toBeGreaterThan(0);
        await computedPaint(segment, i < filled ? paint : tracks['sinking-funds']);
    }
}

async function snapshot(data: Awaited<ReturnType<typeof financeEmulator>>) {
    const ids = (await data.list('goals')).map(goal => String(goal.id)).sort();
    return Promise.all(ids.map(async id => ({ id, document: await data.get('goals/' + id) })));
}

function checkPersisted(before: Awaited<ReturnType<typeof snapshot>>, after: Awaited<ReturnType<typeof snapshot>>) {
    expect.soft(after.map(goal => goal.id), 'Firestore goal document IDs').toEqual(before.map(goal => goal.id));
    expect.soft(after, 'Full Firestore goal documents').toEqual(before);
    for (const { id, document } of before) {
        const saved = after.find(goal => goal.id === id)?.document ?? {};
        expect.soft(Object.hasOwn(saved, 'color'), id + ' color field presence').toBe(Object.hasOwn(document, 'color'));
        expect.soft(saved.color, id + ' saved color').toBe(document.color);
        expect.soft(saved.savedAmount, id + ' saved dollars').toBe(document.savedAmount);
        expect.soft(Object.hasOwn(saved, 'targetAmount'), id + ' target field presence').toBe(Object.hasOwn(document, 'targetAmount'));
        expect.soft(saved.targetAmount, id + ' target dollars').toBe(document.targetAmount);
    }
}

const classColor = 'text-purple-500';
const hexColors = ['#a855f7', '#0bda73'] as const;

for (const route of routes) {
    const cases: { label: string; stored?: string; paint: Paint; persist?: boolean }[] = [
        { label: route === 'sinking-funds' ? 'G1 saved class' : 'R1 saved class', stored: classColor, paint: purpleSwatch },
        { label: 'G1 missing color', paint: defaults[route] },
        { label: 'G1 empty color', stored: '', paint: defaults[route] },
        { label: 'R8 unknown color', stored: 'unknown-color', paint: defaults[route] },
        { label: 'Transparent short hex', stored: '#abc0', paint: defaults[route], persist: true },
        { label: 'Transparent long hex', stored: '#a855f700', paint: defaults[route], persist: true },
    ];
    for (const hex of hexColors) {
        if (route === 'sinking-funds' && hex === '#a855f7') continue;
        cases.push({
            label: route === 'sinking-funds' ? 'R2 saved hex ' + hex : 'G1 saved hex ' + hex,
            stored: hex,
            paint: color(hex),
        });
    }

    for (const fixture of cases) {
        test(fixture.label + ' paints a half fill on ' + route, async ({ page, request }, testInfo) => {
            const amounts: GoalAmounts = { savedAmount: 50, targetAmount: 100 };
            if (fixture.stored !== undefined) amounts.color = fixture.stored;
            const { data, goals: [goal] } = await seed(page, request, fixture.label, [amounts]);
            const before = fixture.persist ? await snapshot(data) : undefined;
            await setLightTheme(page, data);
            await openRoute(page, route);
            await expect(goalName(page, route, goal.name)).toBeVisible();
            const display = goalDisplay(page, route, goal.name);
            if (route === 'sinking-funds') await checkSegments(display, 5, fixture.paint);
            else await checkHalfBar(display, route, fixture.paint);
            if (fixture.label.startsWith('R1 ') || fixture.label.startsWith('R2 ')) {
                await display.screenshot({ path: testInfo.outputPath(route + '-half-fill.png'), animations: 'disabled' })
                    .catch(error => console.log('Screenshot unavailable for ' + route + ': ' + error.message));
            }
            if (before) {
                await page.reload();
                await expect(goalName(page, route, goal.name)).toBeVisible();
                checkPersisted(before, await snapshot(data));
            }
        });
    }
}

type Totals = { label: number; width: number; saved: string; target: string; included: number; shortfall?: boolean };

function checkPercentWidth(declared: string, totals: Totals) {
    expect.soft(declared, 'Total Saved declared CSS width').toMatch(/^\d+(?:\.\d+)?%$/);
    const width = Number.parseFloat(declared);
    expect.soft(width, 'Total Saved width in percent').toBeCloseTo(totals.width, 4);
    if (totals.shortfall) {
        expect.soft(width, 'Positive one-cent shortfall: width above 99%').toBeGreaterThan(99);
        expect.soft(width, 'Positive one-cent shortfall: width below 100%').toBeLessThan(100);
    }
}

async function checkGoalsTotals(page: Page, totals: Totals) {
    const greeting = page.getByText(/^You are .*of the way to your .*total goal\.$/);
    expect.soft(await greeting.locator('span').first().innerText(), 'Greeting percentage').toBe(totals.label + '%');
    expect.soft(await greeting.locator('span').last().innerText(), 'Greeting target dollars').toBe(totals.target);

    const valuation = page.getByText('Total Goal Valuation', { exact: true }).locator('..');
    expect.soft(await valuation.getByRole('heading').innerText(), 'Total Goal Valuation dollars').toBe(totals.target);

    const savedCard = page.getByText('Total Saved', { exact: true }).locator('../..');
    expect.soft(await savedCard.getByText(/% funded$/).innerText(), 'Funded badge').toBe(totals.label + '% funded');
    expect.soft(await savedCard.getByRole('heading').locator('span').first().innerText(), 'Actual saved dollars').toBe(totals.saved);
    expect.soft(await savedCard.getByRole('heading').locator('span').last().innerText(), 'Actual target dollars').toBe('of ' + totals.target);
    const geometry = await barGeometry(savedCard.locator('div.h-1\\.5 > div'));
    checkPercentWidth(geometry.declared, totals);
    if (!totals.shortfall) {
        expect.soft(geometry.fillWidth / geometry.trackWidth, 'Rendered Total Saved fill relative to track')
            .toBeCloseTo(totals.width / 100, 2);
    }
}

async function checkPlanningTotals(page: Page, totals: Totals, guard = false) {
    const tile = page.getByText('Goal Progress', { exact: true }).locator('../..');
    expect.soft(await tile.getByRole('heading').innerText(), 'Goal Progress percentage').toBe(totals.label + '%');
    if (!guard) {
        const caption = 'Across ' + totals.included + ' active goal' + (totals.included === 1 ? '' : 's');
        expect.soft(await tile.locator('p').last().innerText(), 'Goal Progress caption').toBe(caption);
    }
}

const overfundedAndShort = [{ savedAmount: 400, targetAmount: 100 }, { savedAmount: 0, targetAmount: 300 }];
const legacyZero = { savedAmount: 50, targetAmount: 0 };
const legacyOmitted = { savedAmount: 50 };
const quarterFunded = { savedAmount: 50, targetAmount: 200 };
const quarterTotals = { label: 25, width: 25, saved: '$100', target: '$200', included: 1 };
const zeroTotals = { label: 0, width: 0, saved: '$50', target: '$0', included: 0 };

const totalsCases: { label: string; amounts: GoalAmounts[]; totals: Totals; guard?: boolean; search?: boolean }[] = [
    { label: 'R3a weighted totals', amounts: overfundedAndShort, totals: { label: 25, width: 25, saved: '$400', target: '$400', included: 2 } },
    { label: 'R3b hidden third goal', amounts: [...overfundedAndShort, { savedAmount: 90, targetAmount: 200 }], totals: { label: 32, width: 190 / 600 * 100, saved: '$490', target: '$600', included: 3 } },
    { label: 'R4 all overfunded', amounts: [{ savedAmount: 140, targetAmount: 100 }, { savedAmount: 330, targetAmount: 300 }], totals: { label: 100, width: 100, saved: '$470', target: '$400', included: 2 } },
    { label: 'R5 one cent short', amounts: [{ savedAmount: 100, targetAmount: 100 }, { savedAmount: 299.99, targetAmount: 300 }], totals: { label: 99, width: 99.9975, saved: '$399.99', target: '$400', included: 2, shortfall: true } },
    { label: 'R6a zero target only', amounts: [legacyZero], totals: zeroTotals },
    { label: 'R6b zero target with positive target', amounts: [legacyZero, quarterFunded], totals: quarterTotals },
    { label: 'R6d omitted target with positive target', amounts: [legacyOmitted, quarterFunded], totals: quarterTotals },
    { label: 'R7 exact half-percent tie', amounts: [{ savedAmount: 0.29, targetAmount: 2 }], totals: { label: 15, width: 14.5, saved: '$0.29', target: '$2', included: 1 } },
    { label: 'G2 cent-valued totals', amounts: [{ savedAmount: 50.05, targetAmount: 100.10 }, { savedAmount: 100.10, targetAmount: 200.20 }, { savedAmount: 150.15, targetAmount: 300.30 }], totals: { label: 50, width: 50, saved: '$300.30', target: '$600.60', included: 3 }, guard: true, search: true },
];

async function checkSearch(page: Page, names: string[]) {
    await page.getByPlaceholder('Search goals...').fill(names[0]);
    await expect(goalName(page, 'goals', names[0])).toBeVisible();
    for (const name of names.slice(1)) await expect(goalName(page, 'goals', name)).toHaveCount(0);
}

for (const fixture of totalsCases) {
    for (const route of ['goals', 'planning'] as const) {
        test(fixture.label + ' on ' + route, async ({ page, request }) => {
            const { data, goals } = await seed(page, request, fixture.label, fixture.amounts);
            if (fixture.label.startsWith('R6d')) expect(await data.get('goals/' + goals[0].id)).not.toHaveProperty('targetAmount');
            await openRoute(page, route);
            const shown = route === 'planning' ? goals.slice(0, 2) : goals;
            for (const goal of shown) await expect(goalName(page, route, goal.name)).toBeVisible();
            if (route === 'goals') {
                await checkGoalsTotals(page, fixture.totals);
                if (fixture.search) {
                    await checkSearch(page, goals.map(goal => goal.name));
                    await checkGoalsTotals(page, fixture.totals);
                }
            } else {
                await checkPlanningTotals(page, fixture.totals, fixture.guard);
                const rowNames = financialGoals(page).locator('.space-y-6 > div > div:first-child > span:first-child');
                await expect.soft(rowNames).toHaveText(shown.map(goal => goal.name));
                for (const goal of goals.slice(2)) await expect.soft(goalName(page, route, goal.name)).toHaveCount(0);
            }
        });
    }
}

test('R3a weighted totals stay put after Goals search', async ({ page, request }) => {
    const { goals } = await seed(page, request, 'Filtered weighted total', overfundedAndShort);
    await openRoute(page, 'goals');
    for (const goal of goals) await expect(goalName(page, 'goals', goal.name)).toBeVisible();
    await checkSearch(page, goals.map(goal => goal.name));
    await checkGoalsTotals(page, totalsCases[0].totals);
});

for (const route of routes) {
    test('R6c truly omitted target on ' + route, async ({ page, request }) => {
        const { data, goals: [goal] } = await seed(page, request, 'Legacy omitted target', [legacyOmitted]);
        expect(await data.get('goals/' + goal.id)).not.toHaveProperty('targetAmount');
        const before = await snapshot(data);
        const renderErrors: string[] = [];
        page.on('pageerror', error => renderErrors.push(error.message));
        const boundary = page.getByRole('heading', { name: 'Something went wrong', exact: true });
        const namedGoal = goalName(page, route, goal.name);
        if (route === 'sinking-funds') await setLightTheme(page, data);
        await openRoute(page, route);
        await expect(namedGoal.or(boundary)).toBeVisible();
        const initialRenderError = await boundary.isVisible();
        if (initialRenderError) {
            const message = await page.locator('pre').first().innerText();
            console.log('R6c ' + route + ' render error: ' + message);
            expect.soft(message, route + ' card render error').toBe('');
        } else {
            await expect.soft(namedGoal).toBeVisible();
            const display = goalDisplay(page, route, goal.name);
            if (route === 'goals') {
                await checkGoalsTotals(page, zeroTotals);
                await expect.soft(display.getByText('$50', { exact: true })).toBeVisible();
                await expect.soft(display.getByText('Goal: $0', { exact: true })).toBeVisible();
            } else if (route === 'planning') {
                await checkPlanningTotals(page, zeroTotals);
                await expect.soft(display.getByText('0%', { exact: true })).toBeVisible();
                await expect.soft(display.locator('div').last()).toHaveText('$50 / $0');
                const widget = planningSinkingFunds(page);
                const widgetCard = widget.getByRole('heading', { name: goal.name, exact: true }).locator('../../../..');
                await expect(widgetCard).toBeVisible();
                console.log('R6c separate Planning widget: ' + await widgetCard.locator('span.whitespace-nowrap').allTextContents());
            } else {
                await expect.soft(display.getByText('$50', { exact: true })).toBeVisible();
                await expect.soft(display.getByText('of $0', { exact: true })).toBeVisible();
                await checkSegments(display, 0);
                const totalGoal = page.getByText('Total Goal', { exact: true }).locator('../..');
                console.log('R6c Sinking Funds Total Goal: ' + await totalGoal.innerText());
            }
            if (route !== 'sinking-funds') {
                const geometry = await barGeometry(display.locator('div.h-2.overflow-hidden > div'));
                expect.soft(geometry.declared, 'Omitted-target declared row width').toBe('0%');
                expect.soft(geometry.fillWidth, 'Omitted-target rendered row width').toBe(0);
            }
        }
        await page.reload();
        await expect(namedGoal.or(boundary)).toBeVisible();
        if (!initialRenderError) await expect.soft(namedGoal, 'Omitted-target card after reload').toBeVisible();
        expect.soft(renderErrors, route + ' page errors across both visits').toEqual([]);
        checkPersisted(before, await snapshot(data));
    });

    test('G2 mixed goal documents are unchanged after viewing and reloading ' + route, async ({ page, request }) => {
        const { data, goals } = await seed(page, request, 'Preserved goal', [
            { savedAmount: 50, targetAmount: 100, color: classColor },
            { savedAmount: 50, targetAmount: 100, color: '#0bda73' },
            { ...legacyZero, color: classColor },
            { savedAmount: 50, targetAmount: 100 },
            { savedAmount: 50, targetAmount: 100, color: '' },
            { savedAmount: 50, targetAmount: 100, color: 'unknown-color' },
            { savedAmount: 140, targetAmount: 100, color: '#a855f7' },
        ]);
        const before = await snapshot(data);
        expect(before).toHaveLength(goals.length);
        await openRoute(page, route);
        const waitForGoals = async () => {
            for (const goal of goals.slice(0, route === 'planning' ? 2 : goals.length)) {
                await expect(goalName(page, route, goal.name)).toBeVisible();
            }
            if (route === 'planning') {
                const widget = planningSinkingFunds(page);
                for (const goal of goals) {
                    await expect(widget.getByRole('heading', { name: goal.name, exact: true })).toBeVisible();
                }
            }
        };
        await waitForGoals();
        await page.reload();
        await waitForGoals();
        checkPersisted(before, await snapshot(data));
    });
}

test('G3 empty Goals keep the greeting, funded badge and empty list', async ({ page, request }) => {
    await seed(page, request, 'Empty goals', []);
    await openRoute(page, 'goals');
    await expect(page.getByText('No active goals found. Create one to get started!', { exact: true })).toBeVisible();
    await expect.soft(page.getByText(/^You are 0% of the way/)).toBeVisible();
    const savedCard = page.getByText('Total Saved', { exact: true }).locator('../..');
    await expect.soft(savedCard.getByText('0% funded', { exact: true })).toBeVisible();
});

test('G3 empty Planning keeps a zero Goal Progress tile', async ({ page, request }) => {
    await seed(page, request, 'Empty planning', []);
    await openRoute(page, 'planning');
    const tile = page.getByText('Goal Progress', { exact: true }).locator('../..');
    await expect(tile.getByRole('heading')).toHaveText('0%');
});
