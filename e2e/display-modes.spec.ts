import { test, expect } from '@playwright/test';

test.describe('Display Modes Selector', () => {
  test('should toggle between custom order, alphabetical, and by trading exchange views', async ({ page }) => {
    await page.goto('/');

    // Verify display mode dropdown button is present on the action bar
    const displayBtn = page.locator('button[title*="Affichage" i], button[title*="Display View" i], button[title*="View" i]').first();
    await expect(displayBtn).toBeVisible({ timeout: 10000 });

    // Open display mode dropdown
    await displayBtn.click();
    const alphaOption = page.getByText(/Ordre alphabétique|Alphabetical/i).first();
    await expect(alphaOption).toBeVisible();

    // Switch to Alphabetical
    await alphaOption.click();
    await page.waitForTimeout(400);

    // Switch to By Exchange
    await displayBtn.click();
    const exchangeOption = page.getByText(/Par place de cotation|By Trading Market/i).first();
    await expect(exchangeOption).toBeVisible();
    await exchangeOption.click();
    await page.waitForTimeout(400);

    // Verify exchange headers appear (e.g. Euronext Paris or NASDAQ)
    await expect(
      page.getByText('Euronext Paris').or(page.getByText('PARIS')).or(page.getByText('NASDAQ')).first()
    ).toBeVisible({ timeout: 5000 });

    // Switch to Reorganize Mode
    await displayBtn.click();
    const reorderOption = page.getByText(/Réorganisation|Reorganize/i).first();
    await expect(reorderOption).toBeVisible();
    await reorderOption.click();
    await page.waitForTimeout(400);

    // Verify reorder buttons or banner are visible
    const reorderBanner = page.getByText(/flèches haut \/ bas|up \/ down arrows/i).first();
    await expect(reorderBanner).toBeVisible({ timeout: 5000 });

    // Switch back to Custom Order
    await displayBtn.click();
    const customOption = page.getByText(/Liste ordonnée|Custom Order/i).first();
    await expect(customOption).toBeVisible();
    await customOption.click();
    await page.waitForTimeout(400);
  });

  test('switches between the P/E pair and PEG only', async ({ page }) => {
    // Stub the PEG endpoint: growth estimates come from Yahoo and are not what
    // this UI test is about. The same values are served for every symbol.
    await page.route('**/api/tickers/peg?*', async (route) => {
      const url = new URL(route.request().url());
      const symbols = (url.searchParams.get('symbols') || '').split(',').filter(Boolean);
      const pegs = Object.fromEntries(symbols.map((symbol, index) => [symbol, index === 0 ? 0.8 : 2.4]));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ pegs }),
      });
    });

    await page.goto('/');
    await expect(page.locator('tbody tr[data-symbol]').first()).toBeVisible({ timeout: 10000 });

    // Default: two valuation columns, no PEG column.
    await expect(page.locator('[data-testid="th-sort-currentPE"]')).toBeVisible();
    await expect(page.locator('[data-testid="th-sort-forwardPE"]')).toBeVisible();
    await expect(page.locator('[data-testid="th-sort-peg"]')).toHaveCount(0);

    const displayBtn = page.getByTestId('display-mode-selector');
    await displayBtn.click();

    // Keep the dropdown open so users can flip back immediately.
    const metricSwitch = page.getByTestId('metric-mode-switch');
    await metricSwitch.getByRole('button', { name: 'PEG', exact: true }).click();
    await expect(metricSwitch).toBeVisible();

    await expect(page.locator('[data-testid="th-sort-peg"]')).toBeVisible();
    await expect(page.locator('[data-testid="th-sort-currentPE"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="th-sort-forwardPE"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="peg-"]').first()).toBeVisible();

    // The badge on the trigger button shows the active mode while closed.
    await displayBtn.click();
    await expect(metricSwitch).toHaveCount(0);
    await displayBtn.click();
    await expect(displayBtn.getByText('PEG', { exact: true })).toBeVisible();

    await metricSwitch.getByRole('button', { name: /^(P\/E|PER|P\/L|KGV)$/ }).click();
    await expect(page.locator('[data-testid="th-sort-currentPE"]')).toBeVisible();
    await expect(page.locator('[data-testid="th-sort-peg"]')).toHaveCount(0);
  });
});
