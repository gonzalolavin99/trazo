import { expect, test } from '@playwright/test';
import { createBoard, draw, expectOnline, person, shapes, status } from './fixtures';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('share links, change them and delete the board', async ({ page, browser }) => {
  const links = await createBoard(page);
  await draw(page, 'Rectangle', [200, 200], [320, 280]);
  const bob = await person(browser, links.editUrl);
  const viewer = await person(browser, links.viewUrl);
  await expect(shapes(viewer)).toHaveCount(1);

  // Share: both links (this device created the board) and the retention notice.
  await page.getByRole('button', { name: 'Share' }).click();
  const panel = page.getByRole('dialog', { name: 'Share this board' });
  await expect(panel.getByLabel(/^Edit link/)).toHaveValue(new RegExp(`/b/${links.id}#edit=`));
  await expect(panel.getByLabel(/^View link/)).toHaveValue(new RegExp(`/b/${links.id}#view=`));
  await expect(panel).toContainText('Boards nobody opens for 180 days are deleted');
  await panel.getByRole('button', { name: 'Copy' }).first().click();
  await expect(panel.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('#edit=');

  // A viewer only sees the view link and no management.
  await viewer.getByRole('button', { name: 'Share' }).click();
  const viewerPanel = viewer.getByRole('dialog', { name: 'Share this board' });
  await expect(viewerPanel.getByLabel(/^View link/)).toBeVisible();
  await expect(viewerPanel.getByLabel(/^Edit link/)).toHaveCount(0);
  await expect(viewerPanel.getByRole('button', { name: 'Delete board…' })).toHaveCount(0);
  await viewer.keyboard.press('Escape');

  // Change the links: everyone else is disconnected, this tab carries on.
  await panel.getByRole('button', { name: 'Change links…' }).click();
  await panel.getByRole('button', { name: 'Change links', exact: true }).click();
  await expect(status(bob)).toContainText('This link is not valid any more. Ask for a new one.');
  await expect(status(viewer)).toHaveAttribute('data-status', 'error');
  await page.waitForLoadState();
  await expectOnline(page);
  await expect(shapes(page)).toHaveCount(1);
  const fresh = await page.evaluate((id) => {
    const raw = localStorage.getItem(`trazo:links:${id}`);
    return raw ? (JSON.parse(raw) as { editUrl: string; viewUrl: string }) : null;
  }, links.id);
  expect(fresh?.editUrl).not.toContain(links.editUrl.split('#')[1] ?? '');
  // Bob still holds the old (revoked) edit token; given the new view link, he gets in with it.
  const view = new URL(fresh?.viewUrl ?? '');
  const bobTab = await bob.context().newPage(); // a link from a chat opens a new tab
  await bobTab.goto(view.pathname + view.hash);
  await expectOnline(bobTab);
  await expect(shapes(bobTab)).toHaveCount(1);
  await expect(bobTab.getByRole('toolbar', { name: 'Tools' }).getByRole('button')).toHaveText([
    'Select',
    'Hand',
  ]);

  const bob2 = await person(
    browser,
    new URL(fresh?.editUrl ?? '').pathname + new URL(fresh?.editUrl ?? '').hash,
  );
  await expect(shapes(bob2)).toHaveCount(1);

  // Delete: this tab goes home, the others are told.
  await page.getByRole('button', { name: 'Share' }).click();
  await panel.getByRole('button', { name: 'Delete board…' }).click();
  await panel.getByRole('button', { name: 'Delete board', exact: true }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await expect(status(bob2)).toContainText('This board does not exist or was deleted.');
  const leftovers = await page.evaluate(
    (id) => Object.keys(localStorage).filter((k) => k.endsWith(id)),
    links.id,
  );
  expect(leftovers).toEqual([]);
});
