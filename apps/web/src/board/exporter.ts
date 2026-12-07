/**
 * Export to SVG and PNG (TZ-23). The SVG is built from shape state, not from
 * the live DOM, so it has no editor chrome, needs no stylesheet and is the
 * same on every device (tested with snapshots). PNG rasterizes that SVG.
 */
import type { ShapeState } from '@trazo/crdt';
import { codePoints } from '@trazo/crdt';
import { geometryOf, styleOf } from './geometry';
import { pathData } from './simplify';
import type { Box } from './tools';
import { round } from './tools';
import { aabb, arrowHead, boundsOf, endpointsOf } from './transform';

export const EXPORT_PADDING = 24;
const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
const FRAME_LABEL_SIZE = 13;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const attrs = (a: Readonly<Record<string, string | number | undefined>>): string =>
  Object.entries(a)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ` ${k}="${esc(String(typeof v === 'number' ? round(v) : v))}"`)
    .join('');

/** Bounds of what will be drawn, labels included. */
export function exportBounds(shapes: readonly ShapeState[]): Box | null {
  if (shapes.length === 0) return null;
  return aabb(
    shapes.flatMap((s) => {
      const b = boundsOf(s);
      const top = s.type === 'frame' ? b.y - FRAME_LABEL_SIZE - 8 : b.y;
      return [
        { x: b.x, y: top },
        { x: b.x + b.w, y: b.y + b.h },
      ];
    }),
  );
}

/** Greedy word wrap by an average glyph width; explicit newlines are kept. */
export function wrapText(text: string, width: number, fontSize: number): string[] {
  const perLine = Math.max(1, Math.floor(width / (fontSize * 0.55)));
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line === '' ? word : `${line} ${word}`;
      if (codePoints(candidate).length <= perLine || line === '') {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
      // A single word longer than the line is broken.
      while (codePoints(line).length > perLine) {
        const cps = codePoints(line);
        lines.push(cps.slice(0, perLine).join(''));
        line = cps.slice(perLine).join('');
      }
    }
    lines.push(line);
  }
  return lines;
}

function shapeSvg(shape: ShapeState): string {
  const { x, y, w, h, rotation } = geometryOf(shape);
  const { fill, stroke, strokeWidth, opacity } = styleOf(shape);
  const paint = (s: string) => (s === 'currentColor' ? '#1f2937' : s);
  const transform = rotation
    ? `rotate(${round(rotation)} ${round(x + w / 2)} ${round(y + h / 2)})`
    : undefined;
  const base = { fill: paint(fill), stroke: paint(stroke), 'stroke-width': strokeWidth };
  const group = (inner: string, extra: Record<string, string | undefined> = {}) =>
    `<g${attrs({ opacity: opacity === 1 ? undefined : opacity, transform, ...extra })}>${inner}</g>`;
  switch (shape.type) {
    case 'rect':
      return group(`<rect${attrs({ x, y, width: w, height: h, rx: 2, ...base })}/>`);
    case 'ellipse':
      return group(
        `<ellipse${attrs({ cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, ...base })}/>`,
      );
    case 'line':
    case 'arrow': {
      const [a, b] = endpointsOf(shape);
      const line = `<line${attrs({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: paint(stroke), 'stroke-width': strokeWidth, 'stroke-linecap': 'round' })}/>`;
      const head =
        shape.type === 'arrow'
          ? `<polygon${attrs({ points: arrowHead(a, b, 8 + strokeWidth * 2), fill: paint(stroke) })}/>`
          : '';
      return `<g${attrs({ opacity: opacity === 1 ? undefined : opacity })}>${line}${head}</g>`;
    }
    case 'path':
      return group(
        `<path${attrs({ d: pathData(shape.points ?? [], { x, y, w, h }), fill: 'none', stroke: paint(stroke), 'stroke-width': strokeWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })}/>`,
      );
    case 'frame': {
      const name = typeof shape.props.name === 'string' ? shape.props.name : 'Frame';
      return group(
        `<text${attrs({ x, y: y - 6, 'font-family': FONT, 'font-size': FRAME_LABEL_SIZE, fill: '#6b7280' })}>${esc(name)}</text>` +
          `<rect${attrs({ x, y, width: w, height: h, ...base })}/>`,
      );
    }
    case 'text':
    case 'sticky': {
      const fontSize = typeof shape.props.fontSize === 'number' ? shape.props.fontSize : 20;
      const pad = shape.type === 'sticky' ? 12 : 4;
      const lines = wrapText(shape.text ?? '', Math.max(1, w - pad * 2), fontSize);
      const tspans = lines
        .map(
          (line, i) =>
            `<tspan${attrs({ x: x + pad, dy: i === 0 ? fontSize : fontSize * 1.25 })}>${esc(line)}</tspan>`,
        )
        .join('');
      return group(
        `<rect${attrs({ x, y, width: w, height: h, rx: shape.type === 'sticky' ? 4 : 0, ...base })}/>` +
          `<text${attrs({ x: x + pad, y: y + pad, 'font-family': FONT, 'font-size': fontSize, fill: '#1f2937', 'xml:space': 'preserve' })}>${tspans}</text>`,
      );
    }
  }
}

/**
 * A standalone SVG document for `shapes` (paint order, bound arrows already
 * resolved), cropped to their bounds plus padding. Null when there is nothing.
 */
export function exportSvg(
  shapes: readonly ShapeState[],
  {
    background = '#ffffff',
    padding = EXPORT_PADDING,
  }: { background?: string | null; padding?: number } = {},
): { svg: string; width: number; height: number } | null {
  const bounds = exportBounds(shapes);
  if (!bounds) return null;
  const x = Math.floor(bounds.x - padding);
  const y = Math.floor(bounds.y - padding);
  const width = Math.ceil(bounds.x + bounds.w + padding) - x;
  const height = Math.ceil(bounds.y + bounds.h + padding) - y;
  const bg =
    background === null ? '' : `<rect${attrs({ x, y, width, height, fill: background })}/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg"${attrs({ width, height, viewBox: `${x} ${y} ${width} ${height}` })}>` +
    bg +
    shapes.map(shapeSvg).join('') +
    `</svg>`;
  return { svg, width, height };
}

/** Rasterizes an exported SVG at `scale` (browser only). */
export async function svgToPng(
  exported: { svg: string; width: number; height: number },
  scale = 2,
): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([exported.svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(exported.width * scale);
    canvas.height = Math.ceil(exported.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('PNG encoding failed'));
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Saves a blob as a file (browser only). */
export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
