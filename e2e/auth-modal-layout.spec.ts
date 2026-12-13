import { test, expect } from '@playwright/test';

/**
 * Layout regression: the credential divider used to be a centred flex label
 * next to a `w-full` rule. The rule consumed 100% of the modal and flex shrink
 * squeezed the label below its text width, so "Adresse e-mail" wrapped.
 */
test.describe('Auth modal layout & keyboard', () => {
  test('the email divider stays on one line and is left aligned', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /Sign In|Connexion/i }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const divider = dialog.getByText(
      /Or use email|Ou avec votre e-mail|Oder mit E-Mail|O con tu correo|Oppure con e-mail|Ou com e-mail/i
    );
    await expect(divider).toBeVisible();

    const labelBox = await divider.boundingBox();
    const dialogBox = await dialog.boundingBox();
    expect(labelBox).not.toBeNull();
    expect(dialogBox).not.toBeNull();

    // A wrapped two-line label is roughly twice the text line height.
    expect(labelBox!.height).toBeLessThan(24);
    // Left aligned: it starts at the modal's padding, not in its centre.
    expect(labelBox!.x - dialogBox!.x).toBeLessThan(48);
  });

  test('Escape closes the modal', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /Sign In|Connexion/i }).first().click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
