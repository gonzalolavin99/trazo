import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { createBoard, draw, person } from './fixtures';

/** WCAG 2.1 A/AA rules; serious and critical findings fail the build (PLAN §8.6). */
async function scan(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(' ')) }));
}

test('the home page has no serious accessibility violations', async ({ page }) => {
  await page.goto('/');
  expect(await scan(page)).toEqual([]);
});

test('a board, for editors and viewers, has no serious accessibility violations', async ({
  page,
  browser,
}) => {
  const links = await createBoard(page);
  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await draw(page, 'Sticky note', [400, 200], [400, 200]);
  await page.keyboard.type('Nota');
  await page.keyboard.press('Escape');
  expect(await scan(page)).toEqual([]);

  const viewer = await person(browser, links.viewUrl);
  expect(await scan(viewer)).toEqual([]);
});
