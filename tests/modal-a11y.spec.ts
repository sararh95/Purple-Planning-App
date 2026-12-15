import { test, expect, Page } from '@playwright/test';
import { createEmulatorAccount } from './helpers/finance-emulator';

/**
 * Guards the shared <Modal> shell (src/components/modals/Modal.tsx).
 *
 * Before it existed, all 16 dialogs were hand-rolled `fixed inset-0` divs:
 * no role="dialog", no Escape handling, no focus management. Those are exactly
 * the behaviours a typecheck cannot catch and a visual review tends to miss,
 * so they are pinned here.
 */

/**
 * Signs in a throwaway user and lands on Expenses, whose "Add Expense" button
 * opens AddExpenseModal — one of the migrated dialogs. (Goals' "Create New
 * Goal" is an inline panel, not a modal, so it is not a valid target here.)
 */
async function signUpAndGoToExpenses(page: Page) {
    const email = `modal-a11y-${Date.now()}@example.com`;
    const password = 'modal-a11y-pw-123';
    await page.goto('/');
    await createEmulatorAccount(page, email, password);
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
    await page.goto('/#/expenses');
    await openTrigger(page).waitFor({ timeout: 15000 });
}

const openTrigger = (page: Page) =>
    page.getByRole('button', { name: /Add Expense/i }).first();

test('modal exposes a dialog role with an accessible name', async ({ page }) => {
    await signUpAndGoToExpenses(page);
    await openTrigger(page).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Named either by aria-labelledby (default header) or aria-label (custom).
    const name = await dialog.evaluate((el) => {
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) return document.getElementById(labelledBy)?.textContent?.trim() ?? '';
        return el.getAttribute('aria-label') ?? '';
    });
    expect(name.length).toBeGreaterThan(0);
});

test('opening a modal moves focus inside it', async ({ page }) => {
    await signUpAndGoToExpenses(page);
    await openTrigger(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // Focus must land within the panel, not remain on the page behind it.
    const focusInside = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        return !!dialog && !!document.activeElement && dialog.contains(document.activeElement);
    });
    expect(focusInside).toBe(true);
});

test('Escape closes the modal and returns focus to the trigger', async ({ page }) => {
    await signUpAndGoToExpenses(page);
    await openTrigger(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    // Focus restored, so keyboard users are not dumped back at the top of the page.
    const restored = await page.evaluate(() =>
        document.activeElement?.textContent?.includes('Add Expense') ?? false
    );
    expect(restored).toBe(true);
});

test('body scroll is locked while a modal is open and released after', async ({ page }) => {
    await signUpAndGoToExpenses(page);

    await openTrigger(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect
        .poll(() => page.evaluate(() => document.body.style.overflow))
        .toBe('hidden');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect
        .poll(() => page.evaluate(() => document.body.style.overflow))
        .not.toBe('hidden');
});
