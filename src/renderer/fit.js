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
