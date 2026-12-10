/**
 * Render benchmark (TZ-27, PLAN §11): 2 000 shapes on screen, panned with the
 * hand tool, at 30 fps or more. The frame times come from requestAnimationFrame
 * in the page; the result is written to $BENCH_OUT (JSON) when set.
 */
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { canvas, createBoard, draw, shapes, tool } from '../e2e/fixtures';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const TARGET_FPS = 30;

test('pans a board of 2 048 shapes at 30 fps or more', async ({ page }) => {
  test.setTimeout(120_000);
  await createBoard(page);
  await draw(page, 'Rectangle', [40, 40], [70, 60]);
  // Doubling with select all + duplicate: 2^11 = 2 048 shapes.
  for (let i = 0; i < 11; i++) {
    await page.keyboard.press('Escape');
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press(`${mod}+d`);
    await expect(shapes(page)).toHaveCount(2 ** (i + 1), { timeout: 30_000 });
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // Zoom to fit, so every shape is on screen (no culling help).
  await page.keyboard.press('Shift+1');
  await expect(page.locator('.status[role="status"]')).toHaveText('Online', { timeout: 30_000 });

  await tool(page, 'Hand');
  const box = await canvas(page).boundingBox();
  if (!box) throw new Error('no canvas');
  await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; stop_: boolean };
    w.frames_ = [];
    w.stop_ = false;
    const tick = (t: number) => {
      w.frames_.push(t);
      if (!w.stop_) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    performance.mark('pan-start');
  });
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 4;
    await page.mouse.move(cx + Math.cos(a) * 150, cy + Math.sin(a) * 100);
  }
  await page.mouse.up();
  const frames = await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; stop_: boolean };
    w.stop_ = true;
    performance.mark('pan-end');
    return w.frames_;
  });

  const deltas = frames.slice(1).map((t, i) => t - (frames[i] as number));
  deltas.sort((a, b) => a - b);
  const total = (frames.at(-1) ?? 0) - (frames[0] ?? 0);
  const fps = ((frames.length - 1) / total) * 1000;
  const p95 = deltas[Math.floor(deltas.length * 0.95)] ?? Infinity;
  const result = {
    'render-2k-fps': Math.round(fps * 10) / 10,
    'render-2k-p95-frame': Math.round(p95 * 10) / 10,
  };
  console.log(
    `render: ${result['render-2k-fps']} fps, p95 frame ${result['render-2k-p95-frame']} ms (${String(frames.length)} frames)`,
  );
  if (process.env.BENCH_OUT)
    writeFileSync(process.env.BENCH_OUT, `${JSON.stringify(result, null, 2)}\n`);
  expect(fps).toBeGreaterThanOrEqual(TARGET_FPS);
});
