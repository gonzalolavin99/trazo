import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.use({ locale: 'es-ES' });

test('a Spanish browser gets the app in Spanish', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await page.getByRole('button', { name: 'Nueva pizarra' }).click();
  await page.waitForURL(/\/b\//);
  await expect(page.locator('.status[role="status"]')).toHaveText('En línea');
  const tools = page.getByRole('toolbar', { name: 'Herramientas' });
  await tools.getByRole('button', { name: 'Rectángulo' }).click();
  await expect(tools.getByRole('button', { name: 'Rectángulo' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Compartir' }).click();
  await expect(page.getByRole('dialog', { name: 'Compartir esta pizarra' })).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});
