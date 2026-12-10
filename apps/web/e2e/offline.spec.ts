import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { createBoard, draw, expectOnline, person, shapeIds, shapes, status } from './fixtures';

/**
 * Cuts the sync connection of a context while keeping HTTP up, so pages can
 * still load (there is no service worker): new WebSockets are closed at once.
 */
async function network(context: BrowserContext) {
  let offline = false;
  await context.routeWebSocket(/\/ws$/, (ws) => {
    if (offline) void ws.close({ code: 1006 });
    else ws.connectToServer();
  });
  return {
    set offline(value: boolean) {
      offline = value;
    },
  };
}

/** Shapes created on this device and stored in its offline outbox (IndexedDB). */
function storedCreates(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('trazo');
        open.onerror = () => {
          reject(new Error('cannot open IndexedDB'));
        };
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('outbox').objectStore('outbox').getAll();
          all.onsuccess = () => {
            db.close();
            resolve((all.result as { kind: string }[]).filter((op) => op.kind === 'create').length);
          };
        };
      }),
  );
}

test('edits made offline survive a reload and sync when back online', async ({ page, browser }) => {
  const net = await network(page.context());
  const links = await createBoard(page);
  const bob = await person(browser, links.editUrl);

  net.offline = true;
  await page.reload();
  await expect(status(page)).toHaveAttribute('data-status', 'offline');

  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await draw(page, 'Ellipse', [400, 200], [500, 300]);
  await expect(shapes(page)).toHaveCount(2);
  // A reload right after a change can beat the IndexedDB write; wait for it.
  await expect.poll(() => storedCreates(page)).toBe(2);

  // Still offline after a reload: the shapes come back from this device.
  await page.reload();
  await expect(status(page)).toHaveAttribute('data-status', 'offline');
  await expect(shapes(page)).toHaveCount(2);
  await expect(shapes(bob)).toHaveCount(0);

  // Meanwhile Bob keeps working online.
  await draw(bob, 'Rectangle', [200, 400], [300, 450]);

  net.offline = false;
  await page.reload();
  await expectOnline(page);
  await expect(shapes(bob)).toHaveCount(3);
  await expect(shapes(page)).toHaveCount(3);
  expect((await shapeIds(page)).sort()).toEqual((await shapeIds(bob)).sort());
});

test('a reload keeps the board and its connection', async ({ page }) => {
  await createBoard(page);
  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await expect(status(page)).toHaveText('Online');
  const ids = await shapeIds(page);
  await page.reload();
  await expectOnline(page);
  expect(await shapeIds(page)).toEqual(ids);
});
