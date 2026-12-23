// The Tone Curve Module's contents: tabs that pick the Point, Red, Green or Blue Curve, and a
// graph that draws the picked curve over the Histogram's counts for its channel, whose control points the user places,
// drags and removes with the mouse or the keyboard. Holding Shift or Control locks a drag to one direction. Points are
// [input, output] pairs of whole sRGB levels, 0…255, sorted by input. develop.wgsl applies the curves through the table
// curvesTable() bakes.
import { barHeights, selectableTabs } from './histogram.js';

/** The Tone Curve's curves: their Develop settings key, name, tab text, and the Histogram counts drawn behind them. */
export const CURVES = [
  { key: 'pointCurve', name: 'Point Curve', tab: 'Point', channel: 'luminance' },
  { key: 'redCurve', name: 'Red Curve', tab: 'R', channel: 'red' },
  { key: 'greenCurve', name: 'Green Curve', tab: 'G', channel: 'green' },
  { key: 'blueCurve', name: 'Blue Curve', tab: 'B', channel: 'blue' },
];

const MOST_POINTS = 16;
export const CURVE_TABLE_SIZE = 4096;
/** How close, in CSS px, a click must be to the curve to add a point, and how far off the graph a drag removes one. */
const REACH = 8;
const OFF_GRAPH = 16;

/**
 * The curve through `points`, as a function of the input level, not clamped. It is the cubic spline of Adobe's DNG SDK
 * (dng_spline_solver in dng_spline.cpp), written here from its algorithm: the natural cubic spline, whose second
 * derivative is continuous and 0 at the end points, drawn between each pair of points as a cubic Hermite piece with
 * the slopes it solves for. Flat outside the end points.
 * @param {number[][]} points at least 2, sorted by input
 */
export function spline(points) {
  const n = points.length;
  const x = points.map((point) => point[0]);
  const y = points.map((point) => point[1]);
  const width = x.slice(1).map((next, i) => next - x[i]);
  const slope = width.map((w, i) => (y[i + 1] - y[i]) / w);

  // The slopes at the points solve a tridiagonal system, row i: below × s[i−1] + diagonal × s[i] + above × s[i+1] = right.
  // Inside, it makes the second derivative continuous; at each end, 0.
  const below = [0];
  const diagonal = [2];
  const above = [1];
  const right = [3 * slope[0]];
  for (let i = 1; i < n - 1; i++) {
    below.push(width[i]);
    diagonal.push(2 * (width[i - 1] + width[i]));
    above.push(width[i - 1]);
    right.push(3 * (width[i] * slope[i - 1] + width[i - 1] * slope[i]));
  }
  below.push(1);
  diagonal.push(2);
  above.push(0);
  right.push(3 * slope[n - 2]);
  // Thomas's algorithm: eliminate below the diagonal, then substitute back.
  for (let i = 1; i < n; i++) {
    const factor = below[i] / diagonal[i - 1];
    diagonal[i] -= factor * above[i - 1];
    right[i] -= factor * right[i - 1];
  }
  const s = new Array(n);
  s[n - 1] = right[n - 1] / diagonal[n - 1];
  for (let i = n - 2; i >= 0; i--) s[i] = (right[i] - above[i] * s[i + 1]) / diagonal[i];

  return (at) => {
    if (at <= x[0]) return y[0];
    if (at >= x[n - 1]) return y[n - 1];
    let i = 0;
    while (at > x[i + 1]) i++;
    const t = (at - x[i]) / width[i];
    const u = 1 - t;
    return (y[i] * (1 + 2 * t) + s[i] * width[i] * t) * u * u + (y[i + 1] * (3 - 2 * t) - s[i + 1] * width[i] * u) * t * t;
  };
}

/** The curve through `points` as the lookup texture holds it: 4096 outputs, 0…1, for inputs evenly from 0 to 1. */
export function curveTable(points) {
  const curve = spline(points);
  return Float32Array.from({ length: CURVE_TABLE_SIZE }, (_, i) =>
    Math.min(Math.max(curve((i / (CURVE_TABLE_SIZE - 1)) * 255) / 255, 0), 1),
  );
}

/**
 * The Tone Curve's lookup texture, as develop.wgsl reads it: for each of the 4096 inputs, the Red, Green and Blue
 * Curves' outputs in red, green and blue, and the Point Curve's in alpha.
 */
export function curvesTable({ pointCurve, redCurve, greenCurve, blueCurve }) {
  const tables = [redCurve, greenCurve, blueCurve, pointCurve].map(curveTable);
  return Float32Array.from({ length: CURVE_TABLE_SIZE * 4 }, (_, i) => tables[i % 4][Math.floor(i / 4)]);
}

/** Whether the curve through `points` is the diagonal from black to white, which changes nothing. */
export function isStraight(points) {
  return points[0][0] === 0 && points.at(-1)[0] === 255 && points.every(([input, output]) => input === output);
}

/**
 * Adds the Tone Curve's tabs and graph to `container`. Calls `onChange` with the changed curve's Develop settings key and its new
 * points whenever the user changes them. It is disabled while `fieldset` is.
 */
export function createToneCurve(container, fieldset, onChange) {
  // In the Histogram's style. Which tab is picked isn't saved, so a restart is back on Point.
  const tabRow = element('div', { className: 'histogram-tabs tone-curve-tabs', role: 'tablist', ariaLabel: 'Curves' });
  const graph = element('div', { className: 'tone-curve-graph', id: 'tone-curve-graph', role: 'group' });
  const tabs = CURVES.map(({ name, tab }, i) => {
    const button = element('button', { type: 'button', role: 'tab', ariaLabel: name, ariaSelected: String(i === 0), tabIndex: i ? -1 : 0, textContent: tab });
    button.setAttribute('aria-controls', graph.id);
    return button;
  });
  const surface = element('canvas', { ariaHidden: 'true' });
  const readout = element('p', { className: 'tone-curve-readout', hidden: true });
  tabRow.append(...tabs);
  graph.append(surface, readout);
  container.append(tabRow, graph);

  const context = surface.getContext('2d');
  const style = getComputedStyle(surface);
  /** Every curve's points, by its Develop settings key. */
  let curves = Object.fromEntries(CURVES.map(({ key }) => [key, [[0, 0], [255, 255]]]));
  /** The curve being edited, one of CURVES, its points and the spline through them. Set by pick(). */
  let picked;
  /** @type {number[][]} */
  let points;
  let curve;
  /** The Histogram's counts ({ red, green, blue, luminance }), or null. */
  let counts = null;
  /** The point being dragged: its index, the other points, whether it's an end point, and where it is. Or null. */
  let drag = null;
  /** The index of the point last pressed, or -1. A double-click goes to the graph, which captured the pointer. */
  let pressed = -1;
  const pointElements = [];

  function change(newPoints) {
    points = curves[picked.key] = newPoints;
    curve = spline(points);
    render();
    onChange(picked.key, points);
  }

  /** Shows the curve `picked` in the graph, in its own colour. */
  function pick(newPicked) {
    drag = null; // or a drag still held would write the old curve's points into this one
    picked = newPicked;
    graph.ariaLabel = picked.name;
    graph.style.color = `var(--tone-curve-${picked.channel})`; // the curve and its points
    points = curves[picked.key];
    curve = spline(points);
    render();
  }
  selectableTabs(tabs, (tab) => pick(CURVES[tabs.indexOf(tab)]));

  /** The levels under the pointer, unrounded, and how far outside the graph it is in CSS px. */
  function levelsAt(event) {
    const { left, top, width, height } = surface.getBoundingClientRect(); // inside the graph's border
    const [dx, dy] = [event.clientX - left, event.clientY - top];
    const outside = Math.max(-dx, dx - width, -dy, dy - height);
    return { input: (dx / width) * 255, output: (1 - dy / height) * 255, outside, height };
  }

  const level = (value) => Math.round(Math.min(Math.max(value, 0), 255));
  /** The inputs the point at `index` of `others` (the points without it) may take: between its neighbours'. */
  const inputRange = (others, index) => [index > 0 ? others[index - 1][0] + 1 : 0, index < others.length ? others[index][0] - 1 : 255];

  function showReadout(input, output) {
    readout.hidden = input === null;
    if (input !== null) readout.textContent = `Input ${input}   Output ${output}`;
  }

  /** The only way the keys held let a point be dragged: 'vertical' for Shift, 'horizontal' for Control, or '' for any way. */
  const lockOf = (event) => (event.shiftKey ? 'vertical' : event.ctrlKey ? 'horizontal' : '');
  const showLock = (event) => (graph.dataset.lock = lockOf(event)); // the cursor
  // On the window, so that the cursor changes with the key, wherever the focus is.
  window.addEventListener('keydown', showLock);
  window.addEventListener('keyup', showLock);

  graph.addEventListener('pointerdown', (event) => {
    if (fieldset.disabled || event.button !== 0) return;
    let index = (pressed = pointElements.indexOf(event.target));
    if (index === -1) {
      // A click on the curve adds a point there.
      const { input, output, height } = levelsAt(event);
      const at = level(input);
      index = points.findIndex(([x]) => x >= at);
      if (index === -1) index = points.length;
      const onCurve = (Math.abs(curve(at) - output) * height) / 255 <= REACH;
      if (!onCurve || points.length >= MOST_POINTS || points[index]?.[0] === at) return;
      change(points.toSpliced(index, 0, [at, level(curve(at))]));
    }
    pointElements[index].focus();
    drag = { index, others: points.toSpliced(index, 1), end: index === 0 || index === points.length - 1, at: points[index] };
    graph.setPointerCapture(event.pointerId);
    showReadout(...points[index]);
  });

  graph.addEventListener('mousedown', (event) => {
    if (drag) event.preventDefault(); // or it takes focus from the point
  });

  graph.addEventListener('pointermove', (event) => {
    showLock(event); // a key can change while another app has the keyboard
    const { input, output, outside } = levelsAt(event);
    if (!drag) {
      const inside = outside <= 0 && !fieldset.disabled;
      showReadout(inside ? level(input) : null, inside ? level(curve(level(input))) : 0);
      return;
    }
    const { index, others, end, at } = drag;
    const lock = lockOf(event);
    const [lowest, highest] = inputRange(others, index);
    const point = [
      lock === 'vertical' ? at[0] : Math.min(Math.max(level(input), lowest), highest),
      lock === 'horizontal' ? at[1] : level(output),
    ];
    drag.at = point;
    // Dragged off the graph, the point is gone, unless it's an end point or locked; dragged back, it returns.
    const removed = !end && !lock && outside > OFF_GRAPH;
    change(removed ? others : others.toSpliced(index, 0, point));
    showReadout(...(removed ? [null] : point));
  });

  graph.addEventListener('lostpointercapture', () => {
    drag = null;
    showReadout(null);
  });
  graph.addEventListener('pointerleave', () => {
    if (!drag) showReadout(null);
  });

  function remove(index) {
    if (index === 0 || index === points.length - 1) return;
    change(points.toSpliced(index, 1));
    pointElements[index - 1].focus();
  }

  graph.addEventListener('dblclick', () => {
    if (pressed !== -1 && !fieldset.disabled) remove(pressed);
  });

  graph.addEventListener('keydown', (event) => {
    const index = pointElements.indexOf(event.target);
    if (index === -1 || fieldset.disabled) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove(index);
      return;
    }
    const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] }[event.key] ?? [];
    if (dx === undefined) return;
    event.preventDefault(); // or the Inspector scrolls
    const step = event.shiftKey ? 10 : 1;
    const others = points.toSpliced(index, 1);
    const [lowest, highest] = inputRange(others, index);
    const [input, output] = points[index];
    change(others.toSpliced(index, 0, [Math.min(Math.max(input + dx * step, lowest), highest), level(output + dy * step)]));
  });

  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
    surface.width = inlineSize;
    surface.height = blockSize;
    draw();
  }).observe(surface, { box: 'device-pixel-content-box' });

  function render() {
    while (pointElements.length < points.length) {
      const point = element('div', { className: 'tone-curve-point', role: 'slider', ariaValueMin: '0', ariaValueMax: '255' });
      graph.append(point);
      pointElements.push(point);
    }
    while (pointElements.length > points.length) pointElements.pop().remove();
    points.forEach(([input, output], i) => {
      const point = pointElements[i];
      point.style.left = `${(input / 255) * 100}%`;
      point.style.top = `${(1 - output / 255) * 100}%`;
      point.ariaLabel = `Control point ${i + 1}`;
      point.ariaValueNow = String(output);
      point.ariaValueText = `Input ${input}, Output ${output}`;
      point.tabIndex = fieldset.disabled ? -1 : 0;
    });
    draw();
  }

  function draw() {
    const { width, height } = surface;
    context.clearRect(0, 0, width, height);
    if (counts) {
      const bars = barHeights([counts[picked.channel]])[0];
      context.fillStyle = style.getPropertyValue(`--tone-curve-histogram-${picked.channel}`);
      context.beginPath();
      context.moveTo(0, height);
      bars.forEach((bar, bin) => {
        context.lineTo((bin / bars.length) * width, height * (1 - bar));
        context.lineTo(((bin + 1) / bars.length) * width, height * (1 - bar));
      });
      context.lineTo(width, height);
      context.fill();
    }
    context.strokeStyle = style.getPropertyValue('--border');
    context.lineWidth = devicePixelRatio;
    context.beginPath();
    for (const quarter of [1, 2, 3]) {
      const across = Math.round((quarter / 4) * width) + 0.5;
      const down = Math.round((quarter / 4) * height) + 0.5;
      context.moveTo(across, 0);
      context.lineTo(across, height);
      context.moveTo(0, down);
      context.lineTo(width, down);
    }
    context.stroke();
    context.strokeStyle = style.color;
    context.lineWidth = 1.5 * devicePixelRatio;
    context.beginPath();
    for (let x = 0; x <= width; x++) {
      const output = Math.min(Math.max(curve((x / width) * 255), 0), 255);
      context.lineTo(x, height * (1 - output / 255));
    }
    context.stroke();
  }

  pick(CURVES[0]);

  return {
    /** Shows a newly opened Document's curves from its `developSettings`, and lets the user change them if `fieldset` is now enabled. */
    show(developSettings) {
      curves = Object.fromEntries(CURVES.map(({ key }) => [key, developSettings[key]]));
      pick(picked);
    },

    /** Draws the Histogram's `newCounts` ({ red, green, blue, luminance }) behind the curve, or nothing for null. */
    showCounts(newCounts) {
      counts = newCounts;
      draw();
    },
  };
}

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}
