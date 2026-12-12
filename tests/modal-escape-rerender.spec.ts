import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// BL-O213. Synthetic emulator data. Recharts listens for Escape on the document too,
// and its listener runs before the dialog's. If the page re-renders between the two,
// a dialog that swaps its listener on every render loses that key press: the old
// listener is removed, and the DOM does not run a listener added during the dispatch.
// Failed about 2 in 100 under CPU load. This test forces the same order every time.
test('Escape closes a dialog even when the page re-renders between key listeners', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'escape-rerender');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2400 });
    await page.goto('/#/expenses');
    await page.reload();
    const search = page.getByPlaceholder('Search transactions...');
    await expect(search).toBeVisible({ timeout: 20000 });

    // Registered before the dialog opens, so it runs first, as the chart's listener does.
    await page.evaluate(() => {
        let count = 0;
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            count += 1;
            const input = document.querySelector<HTMLInputElement>('input[placeholder="Search transactions..."]')!;
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            setValue.call(input, `x${count}`);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    });

    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');

    await expect(dialog).toHaveCount(0, { timeout: 5000 });
    // The page really did re-render before the dialog's listener ran.
    await expect(search).toHaveValue('x1');
});
