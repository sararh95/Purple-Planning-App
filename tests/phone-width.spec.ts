import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';
import { formatLocalDateString } from '../src/utils/dateUtils';

test.use({ viewport: { width: 390, height: 844 } });

const button = (scope: Page | Locator, name: string | RegExp) =>
    scope.getByRole('button', { name, exact: true });
const heading = (scope: Page | Locator, name: string | RegExp) =>
    scope.getByRole('heading', { name, exact: true });
const parent = (locator: Locator) => locator.locator('xpath=..');
const shortMonth = /^[A-Z][a-z]{2} \d{4}$/;
const longMonth = /^[A-Z][a-z]+ \d{4}$/;
const debtName = 'EverydayRewardsCreditCardBalanceAndInterest';
const debt = { id: 'card', type: 'credit_card', balance: 1200, rate: 18, minPayment: 35, dueDate: 12 };

function monthControls(month: Locator) {
    return {
        'Previous month': month.locator('xpath=preceding-sibling::button[1]'),
        Month: month,
        'Next month': month.locator('xpath=following-sibling::button[1]'),
    };
}

type Group = {
    box: Locator;
    items: string[];
    wraps?: boolean;
    excludes?: string[];
    text?: string[];
};

async function measure(
    page: Page,
    header: Locator,
    controls: Record<string, Locator>,
    groups: Record<string, Group> = {},
    hitTargets: string[] = [],
) {
    const main = await page.locator('main').elementHandle();
    const headerElement = await header.elementHandle();
    const controlElements = await Promise.all(Object.entries(controls).map(async ([name, locator]) =>
        ({ name, element: await locator.elementHandle() }),
    ));
    const groupElements = await Promise.all(Object.entries(groups).map(async ([name, group]) =>
        ({ name, element: await group.box.elementHandle(), items: group.items, wraps: group.wraps, excludes: group.excludes, text: group.text }),
    ));

    return page.evaluate(async ({ main, headerElement, controlElements, groupElements, hitTargets }) => {
        if (!main || !headerElement) throw new Error('Page or header detached before measuring');
        await document.fonts.ready;
        const viewport = window.innerWidth;
        const documentWidth = document.documentElement.scrollWidth;
        const violations: string[] = [];
        const describe = (element: Element) => [element.tagName.toLowerCase(), ...element.classList].slice(0, 9).join('.');
        const descendants = Array.from(main.querySelectorAll('*'));
        const clipsHorizontally = (element: Element) => ['auto', 'scroll', 'hidden'].includes(getComputedStyle(element).overflowX);
        const scrollContainers = new Map<Element, string>();
        for (const element of [main, ...descendants]) {
            if (clipsHorizontally(element)) scrollContainers.set(element, describe(element));
        }
        for (let element: Element | null = main.parentElement; element; element = element.parentElement) {
            if (clipsHorizontally(element)) scrollContainers.set(element, describe(element));
            if (element === document.body) break;
        }
        for (let element: Element | null = headerElement; element; element = element.parentElement) {
            scrollContainers.set(element, describe(element));
            if (element === document.body) break;
        }
        for (const group of groupElements) {
            if (!group.element) throw new Error(`${group.name} detached before measuring`);
            scrollContainers.set(group.element, group.name);
        }
        for (const [element, name] of scrollContainers) {
            if (element.scrollWidth > element.clientWidth) {
                violations.push(`${name} scrollWidth ${element.scrollWidth} > clientWidth ${element.clientWidth}`);
            }
        }
        if (documentWidth > viewport) violations.push(`document scrollWidth ${documentWidth} > viewport ${viewport}`);

        const rects = controlElements.map(({ name, element }) => {
            if (!element) throw new Error(`${name} detached before measuring`);
            return { name, element, rect: element.getBoundingClientRect() };
        });
        const groupRects = groupElements.map(group => ({ ...group, rect: group.element!.getBoundingClientRect() }));
        const intersects = (a: DOMRect, b: DOMRect) =>
            a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const contains = (outer: DOMRect, inner: DOMRect) =>
            inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
        const checkViewport = (name: string, rect: DOMRect) => {
            if (rect.left < 0 || rect.right > viewport || rect.width <= 0) {
                violations.push(`${name} outside viewport: ${rect.left} to ${rect.right} (width ${rect.width})`);
            }
        };
        checkViewport('Header', headerElement.getBoundingClientRect());
        for (const [index, { name, rect }] of rects.entries()) {
            checkViewport(name, rect);
            for (const other of rects.slice(index + 1)) {
                if (intersects(rect, other.rect)) violations.push(`${name} overlaps ${other.name}`);
            }
        }
        for (const group of groupRects) {
            const box = group.rect;
            const members = rects.filter(({ name }) => group.items.includes(name));
            for (const { name, rect, element } of members) {
                if (!contains(box, rect)) violations.push(`${name} outside ${group.name}: ${rect.left} to ${rect.right}, box ${box.left} to ${box.right}`);
                if (group.text?.includes(name) && element.scrollWidth > element.clientWidth) {
                    const style = getComputedStyle(element);
                    if (style.textOverflow !== 'ellipsis' || !clipsHorizontally(element)) {
                        violations.push(`${name} text exceeds its box`);
                    }
                }
            }
            for (const other of [...rects, ...groupRects].filter(({ name }) => group.excludes?.includes(name))) {
                if (intersects(box, other.rect)) violations.push(`${group.name} overlaps ${other.name}`);
            }
            if (group.wraps && new Set(members.map(({ rect }) => rect.top)).size < 2) {
                violations.push(`${group.name} uses one row`);
            }
        }
        for (const { name, element, rect } of rects.filter(({ name }) => hitTargets.includes(name))) {
            const { left, top, width, height } = rect;
            const hit = document.elementFromPoint(left + width / 2, top + height / 2);
            if (!element.contains(hit)) violations.push(`${name} centre hits ${hit ? describe(hit) : 'nothing'}`);
        }
        let widest = { element: '', right: 0 };
        for (const element of descendants) {
            const { right } = element.getBoundingClientRect();
            if (right > widest.right) widest = { element: describe(element), right };
        }
        return { documentWidth, viewport, containers: scrollContainers.size, widest, violations };
    }, { main, headerElement, controlElements, groupElements, hitTargets });
}

async function pictures(page: Page, testInfo: TestInfo, name: string, detail?: Locator) {
    await page.screenshot({ path: testInfo.outputPath(`${name}-390.png`) });
    if (detail) await detail.screenshot({ path: testInfo.outputPath(`${name}-detail-390.png`) });
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.screenshot({ path: testInfo.outputPath(`${name}-1280.png`) });
    await page.setViewportSize({ width: 390, height: 844 });
}

function fits(name: string, result: Awaited<ReturnType<typeof measure>>) {
    console.log(`PHONE WIDTH ${name}: ${JSON.stringify(result)}`);
    expect(result.violations, `${name} fits at 390px`).toEqual([]);
}

test('Subscriptions header and filters fit at 390px', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-subscriptions');
    const data = await financeEmulator(page, request);
    const name = 'Household Video and Music Streaming Bundle';
    const startDate = firstOfThisMonth();
    await data.set('subscriptions/bundle', {
        id: 'bundle', name, cost: 20, category: 'Entertainment', startDate, renewalDate: startDate,
        logoText: 'S', logoBg: '#643396', logoColor: '#fff', usage: 'High',
        renewalType: 'Automatic', frequency: 'Monthly', autoPayEnabled: false,
    });
    await page.goto('/#/subscriptions');
    const title = heading(page, 'My Subscriptions');
    await expect(title).toBeVisible();
    await expect(heading(page, name)).toBeVisible();
    const header = title.locator('xpath=ancestor::header[1]');
    const filters = ['All Subscriptions', 'Highest Cost', 'Next Renewal', 'Lowest Usage'];
    const strip = parent(button(page, filters[0]));
    const add = button(header, 'New Subscription');
    const result = await measure(page, header, {
        ...monthControls(button(header, shortMonth)),
        Search: page.getByPlaceholder('Search', { exact: true }),
        'New Subscription': add,
        ...Object.fromEntries(filters.map(label => [label, button(strip, label)])),
    }, { 'Subscription filter strip': { box: strip, items: filters, wraps: true } });
    await pictures(page, testInfo, 'subscriptions', strip);
    fits('Subscriptions', result);

    const before = await data.list('subscriptions');
    await add.click();
    const modalTitle = heading(page, 'Add Subscription');
    await expect(modalTitle).toBeVisible();
    await button(modalTitle.locator('xpath=../..'), 'Cancel').click();
    await expect(modalTitle).toBeHidden();
    expect(await data.list('subscriptions')).toEqual(before);
});

test('Debt header and long-name card controls fit at 390px', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-debt');
    const data = await financeEmulator(page, request);
    await data.set('debts/card', { ...debt, name: debtName });
    await page.goto('/#/debt');
    const title = heading(page, 'Debt Payoff Calculator');
    await expect(title).toBeVisible();
    const header = title.locator('xpath=ancestor::header[1]');
    const cardTitle = heading(page, new RegExp(`^${debtName}`));
    await expect(cardTitle).toBeVisible();
    const card = cardTitle.locator('xpath=ancestor::div[contains(@class,"overflow-hidden")][1]');
    const add = button(header, 'Add Debt');
    const result = await measure(page, header, {
        'Add Debt': add,
        'Save Plan': button(header, 'Save Plan'),
        Snapshots: button(header, 'Snapshots'),
        'Debt name': cardTitle,
        'Debt options': button(card, `Debt options for ${debtName}`),
    }, { 'Debt card': { box: card, items: ['Debt name', 'Debt options'] } });
    await pictures(page, testInfo, 'debt');
    fits('Debt', result);

    const before = await data.list('debts');
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Add Debt' });
    await expect(dialog).toBeVisible();
    await button(dialog, 'Close dialog').click();
    await expect(dialog).toBeHidden();
    expect(await data.list('debts')).toEqual(before);
});

test('Sinking Funds filters wrap and card controls fit at 390px', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-funds');
    const data = await financeEmulator(page, request);
    const name = 'EmergencyFundForUnplannedHouseholdRepairs';
    await data.set('goals/emergency', {
        id: 'emergency', name, targetAmount: 1000, savedAmount: 100, deadline: '2030-06-01',
        monthlyContribution: 30, icon: 'savings', color: 'text-purple-500', frequency: 'monthly',
    });
    await page.goto('/#/sinking-funds');
    const title = heading(page, 'Sinking Funds');
    await expect(title).toBeVisible();
    const cardTitle = heading(page, name);
    await expect(cardTitle).toBeVisible();
    const card = cardTitle.locator('xpath=ancestor::div[contains(@class,"overflow-hidden")][1]');
    const header = parent(button(page, 'Create New Fund')).filter({ has: title });
    const add = button(header, 'Create New Fund');
    const sorts = ['Closest Target Date', 'Highest Progress', 'Alphabetical'];
    const strip = parent(button(page, sorts[0]));
    const result = await measure(page, header, {
        'Create New Fund': add,
        'Search funds': page.getByPlaceholder('Search funds...'),
        ...Object.fromEntries(sorts.map(label => [label, button(strip, label)])),
        'Fund name': cardTitle,
        'Fund options': parent(parent(parent(cardTitle))).getByRole('button'),
        'Edit fund': button(card, 'Edit'),
        'Add funds': button(card, 'Add Funds'),
    }, {
        'Fund sort strip': { box: strip, items: sorts, wraps: true },
        'Fund card': { box: card, items: ['Fund name', 'Fund options', 'Edit fund', 'Add funds'] },
    });
    await pictures(page, testInfo, 'sinking-funds', strip);
    fits('Sinking Funds', result);

    const before = await data.list('goals');
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Create New Goal' });
    await expect(dialog).toBeVisible();
    await button(dialog, 'Cancel').click();
    await expect(dialog).toBeHidden();
    expect(await data.list('goals')).toEqual(before);
});

test('Settings profile and snapshot controls fit at 390px without a display name', async ({ page, request }, testInfo) => {
    const prefix = 'longunbrokenprofileemailfortestingphonewidth';
    await signUp(page, prefix);
    const data = await financeEmulator(page, request);
    await page.goto('/#/settings');
    const title = heading(page, 'Settings');
    await expect(title).toBeVisible();
    const email = page.getByText(new RegExp(`^${prefix}-\\d+@example\\.com$`));
    await expect(email).toBeVisible();
    const name = heading(page, (await email.innerText()).split('@')[0]);
    await expect(name).toBeVisible();
    const row = parent(parent(email));
    const snapshot = button(page, 'New Snapshot');
    const profileItems = ['Avatar', 'Profile name', 'Profile email', 'Edit profile'];
    const result = await measure(page, title.locator('xpath=ancestor::header[1]'), {
        Avatar: parent(email).locator('xpath=preceding-sibling::div[1]'),
        'Profile name': name,
        'Profile email': email,
        'Edit profile': button(row, 'Edit'),
        'New Snapshot': snapshot,
    }, {
        'Profile row': { box: row, items: profileItems },
        'Profile card': { box: parent(row), items: profileItems, text: ['Profile name', 'Profile email'] },
    });
    await pictures(page, testInfo, 'settings', row);
    fits('Settings', result);

    const before = await data.list('snapshots');
    await snapshot.click();
    const formTitle = heading(page, 'Create New Snapshot');
    await expect(formTitle).toBeVisible();
    await button(page, 'Cancel').click();
    await expect(formTitle).toBeHidden();
    expect(await data.list('snapshots')).toEqual(before);
});

test('Budget month picker clears the brand and actions at 390px in both views', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-budget');
    const data = await financeEmulator(page, request);
    const month = firstOfThisMonth().slice(0, 7);
    await page.goto(`/#/budget?month=${month}`);
    const header = page.locator('header').filter({ hasText: 'Purple Planning' }).filter({
        has: page.getByTitle("Import Active Subscriptions as 'Wants'"),
    });
    const monthLabel = header.getByText(longMonth);
    const controls = monthControls(monthLabel);
    const brand = parent(header.getByText('Purple Planning', { exact: true }));
    const importSubs = header.getByTitle("Import Active Subscriptions as 'Wants'");
    const actions = parent(importSubs);
    const picker = parent(monthLabel);
    const measureBudget = () => measure(page, header, {
        ...controls,
        Brand: brand,
        'Import Subs': importSubs,
        Notifications: button(actions, 'notifications'),
        Avatar: parent(actions.getByText('TE', { exact: true })),
    }, {
        'Month picker': { box: picker, items: Object.keys(controls), excludes: ['Brand', 'Budget actions'] },
        'Budget actions': { box: actions, items: ['Import Subs', 'Notifications', 'Avatar'] },
    }, ['Previous month', 'Next month', 'Import Subs']);
    const checkArrows = async () => {
        const original = await monthLabel.innerText();
        await controls['Previous month'].click();
        await expect(monthLabel).not.toHaveText(original);
        await controls['Next month'].click();
        await expect(monthLabel).toHaveText(original);
    };
    await expect(heading(page, /Choose Your\s*Budgeting Strategy/)).toBeVisible();
    const wizard = await measureBudget();
    await pictures(page, testInfo, 'budget-wizard', header);
    if (wizard.violations.length === 0) await checkArrows();
    expect(await data.list('budgets')).toEqual([]);

    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('budgets/food', { id: 'food', category: 'Food', month, limit: 120, spent: 0 });
    await page.reload();
    await expect(heading(page, 'Food')).toBeVisible();
    const dashboard = await measureBudget();
    await pictures(page, testInfo, 'budget-dashboard', header);
    if (dashboard.violations.length === 0) await checkArrows();
    expect(await data.list('budgets')).toMatchObject([{ id: 'food', category: 'Food', month, limit: 120, spent: 0 }]);
    console.log(`PHONE WIDTH Budget wizard: ${JSON.stringify(wizard)}`);
    fits('Budget dashboard and wizard', { ...dashboard, violations: [
        ...dashboard.violations.map(issue => `Dashboard: ${issue}`),
        ...wizard.violations.map(issue => `Wizard: ${issue}`),
    ] });
});

test('Expenses range and liabilities controls fit at 390px', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-expenses');
    const data = await financeEmulator(page, request);
    await data.set('debts/card', { ...debt, name: 'Everyday Card' });
    await page.goto('/#/expenses');
    const title = heading(page, 'Expenses & Debt Management');
    await expect(title).toBeVisible();
    await expect(heading(page, 'Everyday Card')).toBeVisible();
    const header = title.locator('xpath=ancestor::header[1]');
    const liabilities = heading(page, 'Your Liabilities');
    const result = await measure(page, header, {
        ...monthControls(button(header, shortMonth)),
        Daily: button(header, 'Daily'),
        Weekly: button(header, 'Weekly'),
        Monthly: button(header, 'Monthly'),
        Custom: button(header, 'Custom'),
        Liabilities: liabilities,
        Snowball: button(parent(liabilities), /Snowball/),
        Avalanche: button(parent(liabilities), /Avalanche/),
    });
    await pictures(page, testInfo, 'expenses');
    fits('Expenses', result);
});

test('Attack Plan keeps a long debt name and Focus badge in the row at 390px', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-attack-plan');
    const data = await financeEmulator(page, request);
    await data.set('debts/card', { ...debt, name: debtName });
    await page.goto('/#/debt');
    const title = heading(page, 'Debt Payoff Calculator');
    await expect(title).toBeVisible();
    const plan = parent(heading(page, /\bAttack Plan\b/));
    const name = plan.getByText(debtName, { exact: true });
    const focus = plan.getByText('Focus', { exact: true });
    await expect(name).toBeVisible();
    const result = await measure(page, title.locator('xpath=ancestor::header[1]'), {
        'Attack Plan debt name': name,
        'Focus badge': focus,
    }, {
        'Attack Plan row': {
            box: parent(focus),
            items: ['Attack Plan debt name', 'Focus badge'],
            text: ['Attack Plan debt name'],
        },
    });
    await pictures(page, testInfo, 'attack-plan', plan);
    fits('Attack Plan long name', result);
});

test('Motivation keeps a long fund name and View Fund button in the card at 390px', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-motivation');
    const data = await financeEmulator(page, request);
    const name = 'ReplacementFundForHouseholdWaterHeater';
    await data.set('goals/replacement', {
        id: 'replacement', name, targetAmount: 600, savedAmount: 50, deadline: '2030-06-01',
        monthlyContribution: 25, icon: 'savings', color: 'text-purple-500', frequency: 'monthly',
    });
    await page.goto('/#/sinking-funds');
    const title = heading(page, 'Sinking Funds');
    await expect(title).toBeVisible();
    const header = parent(button(page, 'Create New Fund')).filter({ has: title });
    const action = button(page, 'View Fund');
    const card = parent(action);
    const displayedName = card.getByText(`"${name}"`, { exact: true });
    await expect(displayedName).toBeVisible();
    const result = await measure(page, header, {
        'Motivation fund name': displayedName,
        'View Fund': action,
    }, { 'Motivation card': { box: card, items: ['Motivation fund name', 'View Fund'] } });
    await pictures(page, testInfo, 'motivation', card);
    fits('Motivation long name', result);
});

test('Subscriptions fits a long upcoming renewal at 390px (MF-1)', async ({ page, request }, testInfo) => {
    await signUp(page, 'phone-upcoming');
    const data = await financeEmulator(page, request);
    const name = 'HouseholdConcertStreamingMembershipPlusX';
    const today = new Date();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    await data.set('subscriptions/concert', {
        id: 'concert', name, cost: 20, category: 'Entertainment',
        startDate: firstOfThisMonth(), renewalDate: formatLocalDateString(tomorrow),
        logoText: 'C', logoBg: '#643396', logoColor: '#fff', usage: 'Low',
        renewalType: 'Automatic', frequency: 'Monthly', autoPayEnabled: false,
    });
    await page.goto('/#/subscriptions');
    const title = heading(page, 'My Subscriptions');
    const listName = heading(page, name);
    const insightText = parent(heading(page, 'AI Insight: Hidden Savings Alert'));
    const insightName = insightText.getByText(name, { exact: true });
    const renewal = page.getByText(`Upcoming Renewals: ${name}`, { exact: true });
    await expect(title).toBeVisible();
    await expect(listName).toBeVisible();
    await expect(insightName).toBeVisible();
    await expect(renewal).toBeVisible();

    const card = listName.locator('xpath=ancestor::div[contains(@class,"group")][1]');
    const result = await measure(page, title.locator('xpath=ancestor::header[1]'), {
        'Subscription name': listName,
        'Insight name': insightName,
        'Upcoming Renewals message': renewal,
        'Edit Subscription': card.getByTitle('Edit Subscription'),
        Pause: button(card, 'Pause'),
        Cancel: button(card, 'Cancel'),
        Remove: button(card, 'Remove'),
    }, {
        'Subscription logo and name': { box: parent(parent(listName)), items: ['Subscription name'] },
        'Subscription card': { box: card, items: ['Edit Subscription', 'Pause', 'Cancel', 'Remove'] },
        'Insight text': { box: insightText, items: ['Insight name'] },
        'Upcoming Renewals notification': { box: parent(renewal), items: ['Upcoming Renewals message'] },
    });
    await pictures(page, testInfo, 'subscriptions-long-name', card);
    fits('Subscriptions long upcoming renewal', result);
});

test('Budget allocation controls fit at 390px before the icon font loads (MF-2)', async ({ page, request }, testInfo) => {
    // Exercise the allocation layout when the icon font has not arrived yet.
    await page.route('https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:**', route => route.abort());
    await signUp(page, 'phone-allocations');
    const data = await financeEmulator(page, request);
    const month = firstOfThisMonth().slice(0, 7);
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('budgets/food', { id: 'food', category: 'Food', month, limit: 200, spent: 0 });
    await page.goto(`/#/budget?month=${month}`);
    const main = page.locator('main');
    const breakdown = heading(main, 'Allocation Breakdown');
    await expect(breakdown).toBeVisible();
    await expect(heading(main, 'Food')).toBeVisible();
    const header = page.locator('header').filter({
        has: page.getByTitle("Import Active Subscriptions as 'Wants'"),
    });
    const result = await measure(page, header, {
        'Add Debt': button(main, 'Add Debt'),
        'Add Need': button(main, 'Add Need'),
        'Add Want': button(main, 'Add Want'),
        'Add Savings': button(main, 'Add Savings'),
        'Reset to Last Month': button(main, /Reset to Last Month$/),
        'Clear All Allocations': button(main, /Clear All Allocations$/),
        'Scan for Missing Categories': button(main, /Scan for Missing Categories$/),
        'Finish & Save Budget': button(main, /Finish & Save Budget$/),
    });
    await pictures(page, testInfo, 'budget-allocations', parent(breakdown));
    fits('Budget allocation controls', result);
});
