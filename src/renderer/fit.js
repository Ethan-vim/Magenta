// Where to draw a Document inside the Canvas: scaled to fit, never enlarged past 100%, centred.
export function fit(documentW, documentH, canvasW, canvasH) {
  const scale = Math.min(canvasW / documentW, canvasH / documentH, 1);
  const w = documentW * scale;
  const h = documentH * scale;
  return { x: (canvasW - w) / 2, y: (canvasH - h) / 2, w, h };
}
