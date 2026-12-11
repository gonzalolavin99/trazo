/**
 * Records the README demo (TZ-28): two people on one board, side by side.
 * `npm run demo -w @trazo/web` writes frames to demo/frames/ and turns them into docs/demo.gif
 * with ffmpeg. Not part of the test suites.
 */
import { mkdirSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { canvas, createBoard, expectOnline, person, shapes, status, tool } from '../e2e/fixtures';

const FRAMES = new URL('./frames/', import.meta.url).pathname;
const SIZE = { width: 1200, height: 600 };

test('demo', async ({ browser }) => {
  test.setTimeout(120_000);
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  let n = 0;
  const snap = async (alice: Page, bob: Page, times = 1) => {
    for (let i = 0; i < times; i++) {
      const id = String(n++).padStart(4, '0');
      await alice.screenshot({ path: `${FRAMES}a_${id}.png` });
      await bob.screenshot({ path: `${FRAMES}b_${id}.png` });
    }
  };

  const aliceContext = await browser.newContext({ viewport: SIZE });
  let offline = false;
  await aliceContext.routeWebSocket(/\/ws$/, (ws) => {
    if (offline) void ws.close({ code: 1006 });
    else ws.connectToServer();
  });
  const alice = await aliceContext.newPage();
  const links = await createBoard(alice);
  const bob = await person(browser, links.editUrl);
  await bob.setViewportSize(SIZE);
  await snap(alice, bob, 3);

  /** Drags in `page`, taking frames along the way. */
  const drag = async (page: Page, from: [number, number], to: [number, number], steps = 6) => {
    const box = await canvas(page).boundingBox();
    if (!box) throw new Error('no canvas');
    await page.mouse.move(box.x + from[0], box.y + from[1]);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        box.x + from[0] + ((to[0] - from[0]) * i) / steps,
        box.y + from[1] + ((to[1] - from[1]) * i) / steps,
      );
      await snap(alice, bob);
    }
    await page.mouse.up();
    await snap(alice, bob, 2);
  };

  // Alice draws a rectangle; Bob sees it appear.
  await tool(alice, 'Rectangle');
  await drag(alice, [60, 120], [220, 220]);
  await expect(shapes(bob, 'rect')).toHaveCount(1);
  await alice.keyboard.press('Escape');
  await snap(alice, bob, 2);

  // Bob adds a sticky note and types; Alice sees the text as it is typed.
  await tool(bob, 'Sticky note');
  await drag(bob, [520, 120], [520, 120], 1);
  for (const word of ['Ship ', 'it ', 'on ', 'Friday']) {
    await bob.keyboard.type(word);
    await snap(alice, bob);
  }
  await bob.keyboard.press('Escape');
  await bob.keyboard.press('Escape');
  await expect(shapes(alice, 'sticky')).toContainText('Ship it on Friday');
  await snap(alice, bob, 2);

  // Alice connects them with an arrow.
  await tool(alice, 'Arrow');
  await drag(alice, [140, 170], [580, 200]);
  await expect(shapes(bob, 'arrow')).toHaveCount(1);
  await alice.keyboard.press('Escape');

  // Bob moves the note: the arrow follows on both screens.
  await tool(bob, 'Select');
  await drag(bob, [600, 220], [600, 400], 8);
  await bob.keyboard.press('Escape');
  await snap(alice, bob, 2);

  // Alice goes offline and keeps drawing; it syncs when she is back.
  offline = true;
  await alice.reload();
  await expect(status(alice)).toHaveAttribute('data-status', 'offline');
  await snap(alice, bob, 3);
  await tool(alice, 'Ellipse');
  await drag(alice, [80, 330], [260, 440]);
  await alice.keyboard.press('Escape');
  await snap(alice, bob, 4);
  offline = false;
  await alice.reload();
  await expectOnline(alice);
  await expect(shapes(bob, 'ellipse')).toHaveCount(1);
  await snap(alice, bob, 8);
  await aliceContext.close();
});
