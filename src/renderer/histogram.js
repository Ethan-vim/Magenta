// The Histogram at the top of the Inspector, counted on the GPU. Its tabs pick the graph: red, green and blue drawn
// over each other (All), or one of luminance, red, green or blue alone. Its Clipping triangles light up for the
// channels the tab graphs that clip at the black end (shadows) or white end (highlights), in their colour, and turn the
// Canvas's Clipping overlay on and off. Under it, the photo's camera info and the Crop's size, or while the cursor is
// over the photo, the RGB values of the pixel under it in place of the camera info.

/** The counts each tab draws, by the tab's id after `histogram-`. */
const TAB_CHANNELS = {
  all: ['red', 'green', 'blue'],
  luminance: ['luminance'],
  red: ['red'],
  green: ['green'],
  blue: ['blue'],
};

/**
 * Runs everything in `surface`, the Histogram's <canvas>. It starts as an empty frame.
 * @param {HTMLCanvasElement} surface
 * @param {Awaited<ReturnType<typeof import('./pipeline.js').createPipeline>>} pipeline
 * @param {(overlay: { shadows: boolean, highlights: boolean }) => void} onClippingOverlay called when a triangle, J
 *   or K turns the Clipping overlay on or off
 * @param {(counts: Record<string, Float64Array> | null) => void} onCounted called with the counts ({ red, green, blue,
 *   luminance }) when a count lands, and with null when another photo replaces them
 */
export function createHistogram(surface, pipeline, onClippingOverlay, onCounted) {
  const context = surface.getContext('2d');
  const style = getComputedStyle(surface);
  const colours = Object.fromEntries(
    TAB_CHANNELS.all.concat('luminance').map((channel) => [channel, style.getPropertyValue(`--histogram-${channel}`)]),
  );
  const container = surface.closest('.histogram');
  const tabs = [...container.querySelectorAll('[role="tab"]')];
  const triangles = { shadows: container.querySelector('#clipping-shadows'), highlights: container.querySelector('#clipping-highlights') };
  const cameraInfoLine = container.querySelector('#camera-info');
  const sizeLine = container.querySelector('#photo-size');
  const readoutLine = container.querySelector('#rgb-readout');
  /** The channels the selected tab draws. Not saved, so a restart is back on All. */
  let channels = TAB_CHANNELS.all;

  selectableTabs(tabs, (tab) => {
    channels = TAB_CHANNELS[tab.id.replace('histogram-', '')];
    draw(); // from the counts already made
  });

  /** Which Clipping the Canvas marks. Not saved, so a restart turns both off. */
  const overlay = { shadows: false, highlights: false };
  function showOverlay(changes) {
    Object.assign(overlay, changes);
    for (const [end, on] of Object.entries(overlay)) triangles[end].setAttribute('aria-pressed', String(on));
    onClippingOverlay({ ...overlay });
  }
  for (const [end, triangle] of Object.entries(triangles)) {
    triangle.addEventListener('click', () => showOverlay({ [end]: !overlay[end] }));
  }
  // J turns the shadows overlay on or off, K the highlights one. Not while typing in a number or search box, nor while the
  // triangles are disabled. Holding a key toggles once, as its repeats are ignored.
  const KEY_ENDS = { j: 'shadows', k: 'highlights' };
  document.addEventListener('keydown', (event) => {
    const end = KEY_ENDS[event.key.toLowerCase()];
    const typing = event.target.matches('input[type="text"], input[type="search"]');
    if (!end || event.repeat || event.ctrlKey || event.metaKey || event.altKey || typing) return;
    if (triangles[end].disabled) return;
    showOverlay({ [end]: !overlay[end] });
  });

  /** The photo being graphed, or null. */
  let shownPhoto = null;
  /** Its latest counts ({ red, green, blue, luminance }), or null until the first count lands. */
  let counts = null;
  /** Its Crop and Develop settings. */
  let shownEdits = null;
  /** The photo pixel under the cursor ({ x, y }), or null. */
  let hovered = null;
  /** The newest read of the hovered pixel, or null. A read that lands after a newer one was asked for is dropped. */
  let reading = null;

  const read = latestOnly(async (job) => {
    if (job !== reading) return; // already replaced, and maybe its photo destroyed
    const levels = await pipeline.pixel(job.photo, job.crop, job.developSettings, job.x, job.y);
    if (job === reading) showReadout(levels);
  });

  function readHovered() {
    reading = hovered && { photo: shownPhoto, ...shownEdits, ...hovered };
    if (reading) read(reading);
    else showReadout(null);
  }

  /** Shows `levels` ([red, green, blue, alpha], 0 to 255) in place of the camera info, or brings that back for null or a fully transparent pixel. */
  function showReadout(levels) {
    const on = levels !== null && levels[3] > 0;
    if (on) readoutLine.textContent = rgbText(levels);
    readoutLine.hidden = !on;
    cameraInfoLine.hidden = on;
  }

  const count = latestOnly(async ({ photo, crop, developSettings }) => {
    const counted = await pipeline.histogram(photo, crop, developSettings);
    if (photo !== shownPhoto) return; // the photo was replaced meanwhile
    counts = counted;
    draw();
    onCounted(counts);
  });

  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
    surface.width = inlineSize;
    surface.height = blockSize;
    draw();
  }).observe(surface, { box: 'device-pixel-content-box' });

  /** Lights each triangle in the colour of the selected tab's channels clipping at its end (white for luminance), or dims it. */
  function showClipping() {
    const ends = counts ? clipping(counts, channels) : { shadows: [], highlights: [] };
    for (const [end, clipped] of Object.entries(ends)) {
      const lit = RGB.map((channel) => (clipped.includes(channel) || clipped.includes('luminance') ? 255 : 0));
      triangles[end].style.color = clipped.length ? `rgb(${lit})` : '';
      triangles[end].setAttribute(
        'aria-description',
        clipped.length ? `Clipping in ${new Intl.ListFormat('en-GB').format(clipped)}` : 'No clipping',
      );
    }
  }

  function draw() {
    showClipping();
    const { width, height } = surface;
    context.clearRect(0, 0, width, height);
    if (!counts) return;
    // Added together, overlaps show as yellow, cyan, magenta and grey.
    context.globalCompositeOperation = 'lighter';
    barHeights(channels.map((channel) => counts[channel])).forEach((heights, i) => {
      context.fillStyle = colours[channels[i]];
      context.beginPath();
      context.moveTo(0, height);
      heights.forEach((barHeight, bin) => {
        const top = height * (1 - barHeight);
        context.lineTo((bin / heights.length) * width, top);
        context.lineTo(((bin + 1) / heights.length) * width, top);
      });
      context.lineTo(width, height);
      context.fill();
    });
  }

  return {
    /**
     * Graphs `crop` of `photo` through `developSettings`, as soon as the count already running has finished, and shows
     * its size and the photo's `cameraInfo` (see cameraInfoText()).
     */
    show(photo, crop, developSettings, cameraInfo) {
      if (photo !== shownPhoto) {
        for (const button of [...tabs, ...Object.values(triangles)]) button.disabled = false;
        shownPhoto = photo;
        counts = null;
        draw();
        onCounted(null);
        // The title shows all of a line that's too long for the Inspector.
        cameraInfoLine.textContent = cameraInfoLine.title = cameraInfoText(cameraInfo);
        hovered = null; // until the cursor moves over the new photo
      }
      sizeLine.textContent = `${crop.width}\u202f×\u202f${crop.height} px`; // narrow spaces, so the × sits close
      shownEdits = { crop, developSettings };
      count({ photo, crop, developSettings });
      readHovered();
    },

    /** Shows the RGB values of `pixel` ({ x, y } in the photo) in place of the camera info, or brings that back for null. */
    hover(pixel) {
      hovered = pixel;
      readHovered();
    },
  };
}

const RGB = ['red', 'green', 'blue'];

/**
 * Makes `tabs`, buttons with the tab role, select on a click, and move the selection with the arrow keys, Home and
 * End, wrapping round. Calls `onSelect` with the newly selected tab.
 * @param {HTMLButtonElement[]} tabs
 * @param {(tab: HTMLButtonElement) => void} onSelect
 */
export function selectableTabs(tabs, onSelect) {
  function select(tab) {
    for (const each of tabs) {
      each.setAttribute('aria-selected', String(each === tab));
      each.tabIndex = each === tab ? 0 : -1;
    }
    onSelect(tab);
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (event) => {
      const i = tabs.indexOf(tab);
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      const next = tabs[(to + tabs.length) % tabs.length];
      next.focus();
      select(next);
    });
  }
}

/** More than this share of a channel's pixels must sit at an end for it to clip there, so a few stray ones don't. */
const CLIPPING_SHARE = 0.0001;

/**
 * Which of `channels` clip at the black end (shadows) and at the white end (highlights) of `counts`.
 * @param {Record<string, ArrayLike<number>>} counts
 * @param {string[]} channels
 */
export function clipping(counts, channels) {
  const at = (end) =>
    channels.filter((channel) => {
      const bins = counts[channel];
      const total = Array.prototype.reduce.call(bins, (sum, n) => sum + n, 0);
      return total > 0 && bins[end === 'shadows' ? 0 : bins.length - 1] / total > CLIPPING_SHARE;
    });
  return { shadows: at('shadows'), highlights: at('highlights') };
}

/**
 * The camera info line, such as `ISO 100   35 mm   ƒ/2.8   1/250 sec`, leaving out what's missing.
 * @param {{ iso?: number, focalLength?: number, aperture?: number, exposureTime?: number }} cameraInfo
 */
export function cameraInfoText({ iso, focalLength, aperture, exposureTime }) {
  const oneDecimal = (n) => Math.round(n * 10) / 10; // and no trailing .0
  return [
    iso && `ISO ${iso}`,
    focalLength && `${Math.round(focalLength)} mm`,
    aperture && `ƒ/${oneDecimal(aperture)}`,
    exposureTime && (exposureTime < 1 ? `1/${Math.round(1 / exposureTime)} sec` : `${oneDecimal(exposureTime)} sec`),
  ]
    .filter(Boolean)
    .join('   ');
}

/**
 * The RGB readout, such as `R 45.2 %  G 40.1 %  B 38.0 %`, from [red, green, blue] levels 0 to 255. Each value is padded
 * to the width of `100.0` with figure spaces, which are as wide as a tabular digit, so the line never changes width.
 * @param {number[]} levels
 */
export function rgbText([red, green, blue]) {
  const percent = (level) => ((level / 255) * 100).toFixed(1).padStart(5, '\u2007');
  return `R ${percent(red)} %  G ${percent(green)} %  B ${percent(blue)} %`;
}

/** How much each level within 2 of a bin counts towards its bar. */
// shortcut: gaps wider than 4 levels still show as a comb, upgrade to a wider or adaptive kernel if users hit it.
const SMOOTHING = [1, 2, 3, 2, 1];

/**
 * Each channel's bins (counts) as bar heights from 0 to 1. The bins between the first and last are smoothed: a photo
 * has only 256 levels, so a strong Adjustment spreads them apart and leaves empty levels between, which would draw as
 * a comb. All are scaled to the tallest smoothed bar of any channel. The first and last bins, pure black and white,
 * are left exact and can be far taller, so they run off the top instead.
 * @param {ArrayLike<number>[]} channels
 * @returns {number[][]}
 */
export function barHeights(channels) {
  const reach = (SMOOTHING.length - 1) / 2;
  const smoothed = channels.map((bins) =>
    Array.from(bins, (n, bin) => {
      if (bin === 0 || bin === bins.length - 1) return n;
      let sum = 0;
      let weights = 0;
      SMOOTHING.forEach((weight, i) => {
        const from = bin + i - reach;
        if (from < 1 || from > bins.length - 2) return; // not the ends, or past them
        sum += weight * bins[from];
        weights += weight;
      });
      return sum / weights;
    }),
  );
  const tallest = Math.max(...smoothed.flatMap((bars) => bars.slice(1, -1)));
  return smoothed.map((bars) => bars.map((n) => (tallest > 0 ? Math.min(n / tallest, 1) : Math.sign(n))));
}

/**
 * Returns a function that runs `run(job)` one job at a time. A job asked for while one runs waits, and replaces any
 * job already waiting, so the newest always runs next and none in between.
 * @template Job
 * @param {(job: Job) => Promise<void>} run
 * @returns {(job: Job) => void}
 */
export function latestOnly(run) {
  let waiting = null;
  let running = false;
  return async (job) => {
    waiting = job;
    if (running) return;
    running = true;
    while (waiting !== null) {
      const next = waiting;
      waiting = null;
      try {
        await run(next);
      } catch (error) {
        console.error(error);
      }
    }
    running = false;
  };
}
