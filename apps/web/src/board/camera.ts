/** Camera math (docs/PLAN.md §8.1): board = screen / zoom + camera. Pure, for tests. */
import type { Box, Point } from './tools';

export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1 };

const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Zooms by `factor` keeping the board point under `screen` (relative to the canvas) fixed. */
export function zoomAt(camera: Camera, screen: Point, factor: number): Camera {
  const zoom = clampZoom(camera.zoom * factor);
  const bx = screen.x / camera.zoom + camera.x;
  const by = screen.y / camera.zoom + camera.y;
  return { x: bx - screen.x / zoom, y: by - screen.y / zoom, zoom };
}

/** Moves the view by a drag of (dx, dy) screen pixels. */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom };
}

export interface WheelLike {
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0 = pixels, 1 = lines, 2 = pages (WheelEvent.deltaMode). */
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

const LINE_PX = 16;
const PAGE_PX = 800;
const MAX_WHEEL_ZOOM_STEP = 40;

/**
 * Wheel and trackpad: ctrl/cmd + wheel (and pinch, which browsers report as
 * ctrl + wheel) zooms at the pointer; a plain wheel pans.
 */
export function applyWheel(camera: Camera, e: WheelLike, screen: Point): Camera {
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1;
  const dx = e.deltaX * unit;
  const dy = e.deltaY * unit;
  if (e.ctrlKey || e.metaKey) {
    // Pinch sends small deltas; a mouse notch sends ~100 px: cap it to ×1.5 per event.
    const step = Math.max(-MAX_WHEEL_ZOOM_STEP, Math.min(MAX_WHEEL_ZOOM_STEP, dy));
    return zoomAt(camera, screen, Math.exp(-step * 0.01));
  }
  return panBy(camera, -dx, -dy);
}

/** Camera that shows `bounds` centered in a viewport of `size`, never zooming past 100 %. */
export function zoomToFit(
  bounds: Box,
  size: { readonly w: number; readonly h: number },
  padding = 48,
): Camera {
  const availW = Math.max(1, size.w - padding * 2);
  const availH = Math.max(1, size.h - padding * 2);
  const zoom = clampZoom(
    Math.min(1, availW / Math.max(bounds.w, 1), availH / Math.max(bounds.h, 1)),
  );
  return {
    x: bounds.x + bounds.w / 2 - size.w / 2 / zoom,
    y: bounds.y + bounds.h / 2 - size.h / 2 / zoom,
    zoom,
  };
}
