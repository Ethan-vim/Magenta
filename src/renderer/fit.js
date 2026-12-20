/**
 * Where to draw a Document inside the Canvas: scaled to fit, never enlarged past 100% (one photo pixel per CSS px),
 * and centred. The Canvas's size and the result are in device px, whole ones so the Document's edges stay crisp.
 */
export function fit(documentW, documentH, canvasW, canvasH, pixelRatio) {
  const scale = Math.min(canvasW / documentW, canvasH / documentH, pixelRatio);
  const w = documentW * scale;
  const h = documentH * scale;
  return {
    x: Math.round((canvasW - w) / 2),
    y: Math.round((canvasH - h) / 2),
    w: Math.round(w),
    h: Math.round(h),
  };
}

/**
 * The photo pixel ({ x, y }) under the point (px, py) on the Canvas, in device px, with a Document of
 * documentW × documentH drawn at `rect` (from fit()). Null on the empty Canvas around it.
 */
export function photoPixelAt(rect, documentW, documentH, px, py) {
  const x = Math.floor(((px - rect.x) / rect.w) * documentW);
  const y = Math.floor(((py - rect.y) / rect.h) * documentH);
  return x >= 0 && x < documentW && y >= 0 && y < documentH ? { x, y } : null;
}
