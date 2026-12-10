/** Shared helpers for the end-to-end specs: people, boards, drawing. */
import type { Browser, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';

export interface Links {
  readonly id: string;
  readonly editUrl: string;
  readonly viewUrl: string;
}

/** Creates a board through the home page and returns its share links. */
export async function createBoard(page: Page): Promise<Links> {
  await page.goto('/');
  await page.getByRole('button', { name: 'New board' }).click();
  await page.waitForURL(/\/b\/[A-Za-z0-9_-]+$/);
  await expectOnline(page);
  const links = await page.evaluate(() => {
    const entry = Object.entries(localStorage).find(([k]) => k.startsWith('trazo:links:'));
    return entry ? (JSON.parse(entry[1] as string) as Links) : null;
  });
  if (!links) throw new Error('The board links were not stored');
  return { id: links.id, editUrl: rel(links.editUrl), viewUrl: rel(links.viewUrl) };
}

const rel = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.hash}`;
};

/** A new person: a fresh browser context (own storage, own replica id). */
export async function person(browser: Browser, url?: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  if (url) {
    await page.goto(url);
    await expectOnline(page);
  }
  return page;
}

export function status(page: Page): Locator {
  return page.locator('.status[role="status"]');
}

export async function expectOnline(page: Page): Promise<void> {
  await expect(status(page)).toHaveAttribute('data-status', 'online');
}

/** Waits until every local change was acknowledged by the server. */
export async function expectSynced(page: Page): Promise<void> {
  await expectOnline(page);
  await expect(status(page)).toHaveText('Online');
}

export function shapes(page: Page, type?: string): Locator {
  return page.locator(type ? `[data-shape-type="${type}"]` : '[data-shape-id]');
}

export function canvas(page: Page): Locator {
  return page.locator('svg.canvas');
}

/** Picks a tool from the toolbar. */
export async function tool(page: Page, name: string): Promise<void> {
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name }).click();
}

/** Drags on the canvas between two points given relative to its top-left corner. */
export async function drag(
  page: Page,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> {
  const box = await canvas(page).boundingBox();
  if (!box) throw new Error('No canvas');
  await page.mouse.move(box.x + from[0], box.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0], box.y + to[1], { steps: 8 });
  await page.mouse.up();
}

/** Draws a shape with a drag tool and returns to the selection tool. */
export async function draw(
  page: Page,
  name: string,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> {
  await tool(page, name);
  await drag(page, from, to);
}

export async function shapeIds(page: Page, type?: string): Promise<string[]> {
  return shapes(page, type).evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-shape-id') ?? ''),
  );
}
