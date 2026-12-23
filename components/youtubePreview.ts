import { useEffect, useState, useSyncExternalStore } from 'react';
import type { MediaItem } from '../constants';
import { getYouTubeId } from './VideoThumbnail';

/* ============================================================
   YouTube card shape
   ============================================================
   YouTube's only always-present thumbnail (hqdefault.jpg) is 480x360, i.e.
   4:3, with the video letterboxed (16:9 → black bars top and bottom) or
   pillarboxed (Shorts, 4:3 → bars on the sides) inside it. Sizing a card from
   that image's natural size — which the sphere/carousel did — gives a 4:3 card
   with the bars baked in, and the hover embed then letterboxes too.

   The fix: a card takes the VIDEO's shape, and every YouTube image/embed is
   cover-cropped into that shape, which removes exactly the bars.

   Where the shape comes from, best first:
   1. Measured: the bars in hqdefault.jpg tell the true shape. i.ytimg.com
      allows CORS, so a tiny canvas read finds them. Cached per video id.
   2. A /shorts/ link → 9:16.
   3. The item's saved aspectRatio (16:9 for links pasted so far).
*/

const STANDARD_RATIOS = [16 / 9, 4 / 3, 1, 9 / 16, 3 / 4, 21 / 9, 2.39, 1.85, 2, 1.5, 2 / 3];
const snapRatio = (r: number): number | null => {
  let best = 0;
  let bestErr = Infinity;
  for (const s of STANDARD_RATIOS) {
    const err = Math.abs(s - r) / s;
    if (err < bestErr) { bestErr = err; best = s; }
  }
  return bestErr < 0.06 ? best : null;
};

const LS_KEY = 'aether.ytAspect.v3';
const measured = new Map<string, number | null>();
const inflight = new Map<string, Promise<number | null>>();
try {
  const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null;
  if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, number>)) measured.set(k, v);
} catch { /* private mode / bad JSON: just measure again */ }

const persist = () => {
  try {
    const obj: Record<string, number> = {};
    measured.forEach((v, k) => { if (v) obj[k] = v; });
    localStorage.setItem(LS_KEY, JSON.stringify(obj));
  } catch { /* quota / private mode */ }
};

// Exported for tests: reads bar sizes from a W×H luminance grid.
export const aspectFromLuma = (luma: Uint8ClampedArray | number[], W: number, H: number): number | null => {
  const rowDark = (y: number) => {
    let sum = 0, max = 0;
    for (let x = 0; x < W; x++) { const v = luma[y * W + x]; sum += v; if (v > max) max = v; }
    return sum / W < 20 && max < 48;
  };
  const colDark = (x: number, y0: number, y1: number) => {
    let sum = 0, max = 0;
    for (let y = y0; y < y1; y++) { const v = luma[y * W + x]; sum += v; if (v > max) max = v; }
    return sum / Math.max(1, y1 - y0) < 20 && max < 48;
  };
  let top = 0; while (top < H && rowDark(top)) top++;
  if (top >= H / 2) return null; // the whole frame is dark: can't tell
  let bottom = 0; while (bottom < H && rowDark(H - 1 - bottom)) bottom++;
  let left = 0; while (left < W && colDark(left, top, H - bottom)) left++;
  if (left >= W / 2) return null;
  let right = 0; while (right < W && colDark(W - 1 - right, top, H - bottom)) right++;
  // Real bars are symmetric; a dark edge in the picture itself usually isn't.
  if (Math.abs(top - bottom) > 2 || Math.abs(left - right) > 2) return null;
  // A real bar ends at a visible edge: the first picture row/column next to
  // it has light in it. A dark shot fading to black has no such edge, so it
  // can't be told apart from bars — keep the saved shape instead.
  const rowLight = (y: number) => { let m = 0; for (let x = left; x < W - right; x++) m = Math.max(m, luma[y * W + x]); return m; };
  const colLight = (x: number) => { let m = 0; for (let y = top; y < H - bottom; y++) m = Math.max(m, luma[y * W + x]); return m; };
  const w = W - left - right;
  const h = H - top - bottom;
  if (w <= 0 || h <= 0) return null;
  const raw = w / h;
  const snapped = snapRatio(raw);
  // A shape that lands on a standard ratio needs only a modest edge; an
  // unusual one (a creator's own crop) needs a clearly lit edge to be trusted.
  const EDGE = snapped ? 60 : 90;
  const edgeEnds = (y: number) => rowLight(y) >= EDGE;
  if (top > 1 && (!edgeEnds(top) || !edgeEnds(H - 1 - bottom))) return null;
  if (left > 1 && (colLight(left) < EDGE || colLight(W - 1 - right) < EDGE)) return null;
  if (snapped) return snapped;
  return raw > 0.4 && raw < 3 ? Math.round(raw * 100) / 100 : null;
};

export const measureYouTubeAspect = (id: string): Promise<number | null> => {
  if (measured.has(id)) return Promise.resolve(measured.get(id) ?? null);
  const running = inflight.get(id);
  if (running) return running;
  const p = new Promise<number | null>((resolve) => {
    if (typeof document === 'undefined') { resolve(null); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    // A distinct URL, so a cached non-CORS copy of the visible thumbnail is
    // never reused for this CORS read (which would fail it).
    img.src = `https://i.ytimg.com/vi/${id}/hqdefault.jpg?aether=shape`;
    img.onload = () => {
      try {
        const W = 96, H = 72;
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) { resolve(null); return; }
        ctx.drawImage(img, 0, 0, W, H);
        const { data } = ctx.getImageData(0, 0, W, H);
        const luma = new Uint8ClampedArray(W * H);
        for (let i = 0; i < W * H; i++) luma[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
        const r = aspectFromLuma(luma, W, H);
        measured.set(id, r);
        if (r) persist();
        resolve(r);
      } catch {
        resolve(null); // tainted canvas (no CORS) → fall back to saved shape
      }
    };
    img.onerror = () => resolve(null);
  });
  inflight.set(id, p);
  p.finally(() => inflight.delete(id));
  return p;
};

const isShortsLink = (item: MediaItem) =>
  [item.originalUrl, item.fullUrl, item.embedUrl].some((u) => !!u && /youtube\.com\/shorts\//.test(u));

export const declaredYouTubeAspect = (item: MediaItem): number => {
  if (isShortsLink(item)) return 9 / 16;
  const a = item.aspectRatio;
  return a && Number.isFinite(a) && a > 0 ? a : 16 / 9;
};

/** The shape a YouTube card should have (null for non-YouTube items). */
export const useYouTubeAspect = (item: MediaItem): number | null => {
  const id = getYouTubeId(item);
  const [value, setValue] = useState<number | null>(() =>
    id ? measured.get(id) ?? declaredYouTubeAspect(item) : null,
  );
  useEffect(() => {
    if (!id) { setValue(null); return; }
    let alive = true;
    setValue(measured.get(id) ?? declaredYouTubeAspect(item));
    measureYouTubeAspect(id).then((r) => { if (alive && r) setValue(r); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, item.aspectRatio, item.originalUrl]);
  return value;
};

/* ============================================================
   Preview slots: which YouTube cards play without a hover
   ============================================================
   Phones have no hover, so a hover-only preview meant touch users never saw a
   YouTube card move. Instead, the few cards nearest the viewer play muted.
   Each card reports a score (lower = more central/closer, null = off-screen);
   the best LIMIT cards hold a slot. Current holders get a small bonus so slots
   don't flicker between two cards at almost the same distance. Every slot is a
   live YouTube player, so the budget stays small; none under reduced motion
   or Data Saver. */

const prefersNoAutoplay = (): boolean => {
  if (typeof window === 'undefined') return true;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const saveData = (navigator as any).connection?.saveData === true;
  return Boolean(reduced || saveData);
};

const SLOT_LIMIT = (() => {
  if (typeof window === 'undefined') return 0;
  if (prefersNoAutoplay()) return 0;
  const small = window.matchMedia?.('(max-width: 640px)').matches || window.matchMedia?.('(pointer: coarse)').matches;
  return small ? 2 : 3;
})();

const scores = new Map<string, number>();
let holders = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

const recompute = () => {
  timer = null;
  const ranked = [...scores.entries()]
    .map(([k, s]) => [k, holders.has(k) ? s * 0.85 : s] as const)
    .sort((a, b) => a[1] - b[1])
    .slice(0, SLOT_LIMIT)
    .map(([k]) => k);
  const next = new Set(ranked);
  const changed = next.size !== holders.size || ranked.some((k) => !holders.has(k));
  if (!changed) return;
  holders = next;
  listeners.forEach((l) => l());
};

export const reportPreviewScore = (key: string, score: number | null) => {
  if (SLOT_LIMIT === 0) return;
  if (score === null || !Number.isFinite(score)) {
    if (!scores.delete(key)) return;
  } else {
    scores.set(key, score);
  }
  if (!timer) timer = setTimeout(recompute, 350);
};

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const usePreviewSlot = (key: string, enabled: boolean): boolean => {
  const has = useSyncExternalStore(subscribe, () => holders.has(key), () => false);
  useEffect(() => () => reportPreviewScore(key, null), [key]);
  return enabled && has;
};

export const autoPreviewEnabled = SLOT_LIMIT > 0;
