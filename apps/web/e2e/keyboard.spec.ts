import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { expectOnline, shapes } from './fixtures';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const focusIsBoard = (page: Page) =>
  page.evaluate(() => document.activeElement?.classList.contains('canvas') ?? false);

/** Presses Tab until the board has the focus (proves it is reachable). */
async function tabToBoard(page: Page): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await focusIsBoard(page)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('The board is not reachable with Tab');
}

const announced = (page: Page) => page.locator('.visually-hidden[role="status"]').first();

test('a whole session with the keyboard only', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'New board' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/b\//);
  await expectOnline(page);

  await tabToBoard(page);
  // Enter adds a shape of the current tool in the middle of the view.
  await page.keyboard.press('r');
  await page.keyboard.press('Enter');
  await expect(shapes(page, 'rect')).toHaveCount(1);
  await expect(announced(page)).toHaveText('Rectangle selected');

  await page.keyboard.press('s');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(page.locator('textarea')).toBeFocused();
  await page.keyboard.type('Hola');
  await page.keyboard.press('Escape');
  await expect(shapes(page, 'sticky')).toContainText('Hola');
  expect(await focusIsBoard(page)).toBe(true); // Escape returns to the board

  // Tab walks through the shapes while the board has the focus.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(announced(page)).toHaveText('Rectangle selected');
  await page.keyboard.press('Tab');
  await expect(announced(page)).toHaveText('Sticky note “Hola” selected');

  // Nudge, delete, undo.
  const before = await shapes(page, 'sticky').boundingBox();
  await page.keyboard.press('Shift+ArrowRight');
  await expect
    .poll(async () => (await shapes(page, 'sticky').boundingBox())?.x)
    .toBeGreaterThan((before?.x ?? 0) + 5);
  await page.keyboard.press('Delete');
  await expect(shapes(page, 'sticky')).toHaveCount(0);
  await page.keyboard.press(`${mod}+z`);
  await expect(shapes(page, 'sticky')).toHaveCount(1);

  // Past the last shape, Tab leaves the board: no keyboard trap.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await focusIsBoard(page)).toBe(false);

  // The shortcut sheet: opens with ?, traps the focus on Close, closes with Escape.
  await tabToBoard(page);
  await page.keyboard.press('?');
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused();
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(await focusIsBoard(page)).toBe(true);
});
