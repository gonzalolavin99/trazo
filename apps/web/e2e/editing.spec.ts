import { expect, test } from '@playwright/test';
import { canvas, createBoard, drag, draw, person, shapes, tool } from './fixtures';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('undo only reverts my own changes', async ({ page, browser }) => {
  const links = await createBoard(page);
  const bob = await person(browser, links.editUrl);

  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await draw(bob, 'Ellipse', [400, 200], [500, 300]);
  await expect(shapes(page)).toHaveCount(2);
  await expect(shapes(bob)).toHaveCount(2);

  // Alice's undo removes her rectangle, not Bob's newer ellipse.
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+z`);
  await expect(shapes(page, 'rect')).toHaveCount(0);
  await expect(shapes(bob, 'rect')).toHaveCount(0);
  await expect(shapes(bob, 'ellipse')).toHaveCount(1);

  // Redo brings it back everywhere.
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect(shapes(bob, 'rect')).toHaveCount(1);

  // Bob's undo removes his ellipse only.
  await bob.keyboard.press('Escape');
  await bob.keyboard.press(`${mod}+z`);
  await expect(shapes(page, 'ellipse')).toHaveCount(0);
  await expect(shapes(page, 'rect')).toHaveCount(1);
});

test('text typed by one person appears for the other', async ({ page, browser }) => {
  const links = await createBoard(page);
  const bob = await person(browser, links.editUrl);

  await tool(page, 'Sticky note');
  await drag(page, [200, 200], [200, 200]);
  const editor = page.locator('textarea');
  await expect(editor).toBeFocused();
  await page.keyboard.type('Hola, Bob');
  await expect(shapes(bob, 'sticky')).toContainText('Hola, Bob');

  // Bob edits the same note: both see the merged text.
  await page.keyboard.press('Escape');
  await shapes(bob, 'sticky').dblclick();
  await expect(bob.locator('textarea')).toBeFocused();
  await bob.keyboard.press('End');
  await bob.keyboard.type('!');
  await expect(shapes(page, 'sticky')).toContainText('Hola, Bob!');
});

test('arrows stay bound to shapes and frames carry their children', async ({ page, browser }) => {
  const links = await createBoard(page);
  const bob = await person(browser, links.editUrl);

  await draw(page, 'Frame', [100, 100], [600, 450]);
  await draw(page, 'Rectangle', [150, 200], [250, 280]);
  await draw(page, 'Ellipse', [400, 200], [500, 300]);
  await draw(page, 'Arrow', [200, 240], [450, 250]);
  await expect(shapes(bob)).toHaveCount(4);
  await expect(shapes(bob, 'arrow')).toHaveCount(1);

  // Moving the frame (by its edge) moves its children; the arrow follows on Bob's screen.
  const arrowBefore = await shapes(bob, 'arrow').boundingBox();
  const ellipseBefore = await shapes(bob, 'ellipse').boundingBox();
  await page.keyboard.press('Escape');
  await tool(page, 'Select');
  await drag(page, [101, 300], [201, 350]);
  await expect
    .poll(async () => (await shapes(bob, 'ellipse').boundingBox())?.x)
    .toBeCloseTo((ellipseBefore?.x ?? 0) + 100, -1);
  await expect
    .poll(async () => (await shapes(bob, 'arrow').boundingBox())?.y)
    .toBeCloseTo((arrowBefore?.y ?? 0) + 50, -1);

  // Bob moves only the ellipse: the arrow's end stays on it for Alice.
  await tool(bob, 'Select');
  const e = await shapes(bob, 'ellipse').boundingBox();
  if (!e) throw new Error('no ellipse');
  const c = await canvas(bob).boundingBox();
  if (!c) throw new Error('no canvas');
  const from: [number, number] = [e.x + e.width / 2 - c.x, e.y + e.height / 2 - c.y];
  const aliceArrow = await shapes(page, 'arrow').boundingBox();
  await drag(bob, from, [from[0], from[1] + 120]);
  await expect
    .poll(async () => (await shapes(page, 'arrow').boundingBox())?.height)
    .toBeGreaterThan((aliceArrow?.height ?? 0) + 60);
});
