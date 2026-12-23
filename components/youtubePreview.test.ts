import { describe, expect, it } from 'vitest';
import { aspectFromLuma } from './youtubePreview';

// Paint a W×H luminance grid: mid-grey picture inside black bars.
const frame = (W: number, H: number, box: { l: number; t: number; r: number; b: number }) => {
  const a = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      a[y * W + x] = x >= box.l && x < W - box.r && y >= box.t && y < H - box.b ? 120 + ((x * 7 + y * 13) % 60) : 4;
  return a;
};

describe('aspectFromLuma (YouTube hqdefault bars)', () => {
  const W = 96, H = 72;
  it('16:9 video → letterbox top/bottom', () => {
    expect(aspectFromLuma(frame(W, H, { l: 0, t: 9, r: 0, b: 9 }), W, H)).toBeCloseTo(16 / 9);
  });
  it('4:3 video → no bars', () => {
    expect(aspectFromLuma(frame(W, H, { l: 0, t: 0, r: 0, b: 0 }), W, H)).toBeCloseTo(4 / 3);
  });
  it('Short (9:16) → pillarbox left/right', () => {
    expect(aspectFromLuma(frame(W, H, { l: 28, t: 0, r: 28, b: 0 }), W, H)).toBeCloseTo(9 / 16, 1);
  });
  it('an all-dark frame is undecidable', () => {
    expect(aspectFromLuma(new Uint8ClampedArray(W * H), W, H)).toBeNull();
  });
  it('a dark shot with soft dark edges is not a Short', () => {
    // picture fades to near-black at the sides: inner columns stay dim
    const a = frame(W, H, { l: 28, t: 0, r: 28, b: 0 });
    for (let y = 0; y < H; y++) for (let x = 28; x < W - 28; x++) a[y * W + x] = 30 + (x % 5);
    expect(aspectFromLuma(a, W, H)).toBeNull();
  });
  it('a one-sided dark edge is not a bar', () => {
    expect(aspectFromLuma(frame(W, H, { l: 0, t: 20, r: 0, b: 0 }), W, H)).toBeNull();
  });
  it('2:1 video inside the 4:3 thumbnail → 2:1, not left at 16:9', () => {
    expect(aspectFromLuma(frame(W, H, { l: 0, t: 12, r: 0, b: 12 }), W, H)).toBeCloseTo(2);
  });
  it('a standard shape with a dim first picture row still counts', () => {
    const a = frame(W, H, { l: 0, t: 9, r: 0, b: 9 });
    for (const y of [9, H - 10]) for (let x = 0; x < W; x++) a[y * W + x] = 30 + (x % 40);
    expect(aspectFromLuma(a, W, H)).toBeCloseTo(16 / 9);
  });
});
