// Read-only look at the live site from a clean browser: what loads, what the
// console says, and what happens when the Google sign-in button is pressed.
// It never signs in and never writes anything.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const SITE = process.env.SITE ?? 'https://purple-planning.web.app/';
const OUT = 'prod-smoke';
mkdirSync(OUT, { recursive: true });

const log = (...parts) => console.log(new Date().toISOString(), ...parts);
const watch = (page, label) => {
    page.on('console', m => log(`[${label} console.${m.type()}]`, m.text().slice(0, 500)));
    page.on('pageerror', e => log(`[${label} pageerror]`, e.message.slice(0, 500)));
    page.on('requestfailed', r => log(`[${label} requestfailed]`, r.url().slice(0, 200), r.failure()?.errorText));
    page.on('response', r => { if (r.status() >= 400) log(`[${label} HTTP ${r.status()}]`, r.url().slice(0, 200)); });
};

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
watch(page, 'app');

log('open', SITE);
const response = await page.goto(SITE, { waitUntil: 'networkidle', timeout: 60000 });
log('status', response?.status());
const html = await page.content();
log('scripts', [...html.matchAll(/assets\/[\w-]+\.js/g)].map(m => m[0]).slice(0, 5).join(' '));
await page.waitForTimeout(5000);
await page.screenshot({ path: `${OUT}/1-landing.png`, fullPage: true });
log('landing text:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 600));

const google = page.getByRole('button', { name: /google/i }).first();
if (await google.count()) {
    const popupPromise = context.waitForEvent('page', { timeout: 15000 }).catch(() => null);
    await google.click();
    const popup = await popupPromise;
    if (popup) {
        watch(popup, 'popup');
        await popup.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(e => log('popup load', e.message));
        await popup.waitForTimeout(8000);
        log('popup url', popup.url().slice(0, 300));
        log('popup text:', (await popup.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 600));
        await popup.screenshot({ path: `${OUT}/3-popup.png` }).catch(() => {});
    } else {
        log('no popup opened within 15s');
    }
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${OUT}/2-after-click.png`, fullPage: true });
    log('after click text:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 600));
} else {
    log('no Google button found');
}

// Same checks for the auth handler the popup relies on.
const handler = await context.newPage();
watch(handler, 'handler');
const authUrl = 'https://purple-planning.firebaseapp.com/__/auth/iframe?apiKey=x&appName=%5BDEFAULT%5D';
const h = await handler.goto(authUrl, { timeout: 30000 }).catch(e => (log('handler', e.message), null));
log('auth iframe status', h?.status(), 'x-frame-options', h?.headers()['x-frame-options'] ?? '(none)');

await browser.close();
