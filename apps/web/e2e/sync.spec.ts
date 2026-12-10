import { expect, test } from '@playwright/test';
import { createBoard, drag, draw, person, shapeIds, shapes, tool } from './fixtures';

test('two people see each other’s shapes, moves and deletes', async ({ page, browser }) => {
  const links = await createBoard(page);
  const bob = await person(browser, links.editUrl);

  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await expect(shapes(bob, 'rect')).toHaveCount(1);

  await draw(bob, 'Ellipse', [400, 200], [500, 300]);
  await expect(shapes(page, 'ellipse')).toHaveCount(1);
  expect((await shapeIds(page)).sort()).toEqual((await shapeIds(bob)).sort());

  // Alice moves her rectangle; Bob sees it move.
  const rect = shapes(bob, 'rect');
  const before = await rect.boundingBox();
  await page.keyboard.press('Escape');
  await draw(page, 'Select', [260, 240], [360, 290]);
  await expect
    .poll(async () => (await rect.boundingBox())?.x, { intervals: [100] })
    .toBeGreaterThan((before?.x ?? 0) + 50);

  // Bob deletes the ellipse.
  await bob.keyboard.press('Escape');
  await tool(bob, 'Select');
  await shapes(bob, 'ellipse').click();
  await bob.keyboard.press('Delete');
  await expect(shapes(page, 'ellipse')).toHaveCount(0);
  await expect(shapes(page, 'rect')).toHaveCount(1);
});

test('a view link shows the board live but cannot change it', async ({ page, browser }) => {
  const links = await createBoard(page);
  const viewer = await person(browser, links.viewUrl);
  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  await expect(shapes(viewer, 'rect')).toHaveCount(1);

  // Trying to select and delete, then to draw, changes nothing anywhere.
  await viewer.locator('[data-shape-type="rect"]').click();
  await viewer.keyboard.press('Delete');
  const tools = viewer.getByRole('toolbar', { name: 'Tools' }).getByRole('button');
  await expect(tools).toHaveText(['Select', 'Hand']);
  await viewer.keyboard.press('r'); // the rectangle shortcut does nothing either
  await drag(viewer, [400, 300], [500, 380]);
  await viewer.waitForTimeout(500);
  await expect(shapes(page)).toHaveCount(1);
  await expect(shapes(viewer)).toHaveCount(1);
});
