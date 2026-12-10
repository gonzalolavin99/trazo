import { expect, test } from '@playwright/test';
import { createBoard, draw, expectOnline, person, shapes, status } from './fixtures';

test('a board opened once opens again with no network at all, edits included', async ({
  page,
  browser,
}) => {
  const links = await createBoard(page);
  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await expect(status(page)).toHaveText('Online');
  // The service worker takes control of the page once it has cached the shell.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    polling: 100,
  });

  const context = page.context();
  await context.setOffline(true);
  // A cold start: the tab is closed (its offline copy is saved on the way out),
  // then the board is opened again with nothing in memory and no network.
  await page.close({ runBeforeUnload: true });
  const tab = await context.newPage();
  await tab.goto(`/b/${links.id}`);
  await expect(status(tab)).toHaveAttribute('data-status', 'offline');
  await expect(shapes(tab, 'rect')).toHaveCount(1);
  await draw(tab, 'Ellipse', [400, 200], [500, 300]);
  await expect(shapes(tab)).toHaveCount(2);

  // Back online: the edit made offline reaches everyone.
  await context.setOffline(false);
  await tab.reload();
  await expectOnline(tab);
  const bob = await person(browser, links.editUrl);
  await expect(shapes(bob)).toHaveCount(2);
});

test('a second tab opened offline starts from the first tab’s copy', async ({ page }) => {
  const links = await createBoard(page);
  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await expect(status(page)).toHaveText('Online');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    polling: 100,
  });
  // Make the first tab save its snapshot now (it also does a second after a change).
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
  });

  const context = page.context();
  await context.setOffline(true);
  const tab = await context.newPage(); // the first tab keeps its replica
  await tab.goto(`/b/${links.id}`);
  await expect(status(tab)).toHaveAttribute('data-status', 'offline');
  await expect(shapes(tab, 'rect')).toHaveCount(1);
});
