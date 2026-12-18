// The Histogram at the top of the Inspector: red, green and blue drawn over each other, counted on the GPU.

/** CSS custom properties for the channels' colours, in the order of their counts. */
const CHANNEL_COLOURS = ['--histogram-red', '--histogram-green', '--histogram-blue'];

/**
 * Runs everything in `surface`, the Histogram's <canvas>. It starts as an empty frame.
 * @param {HTMLCanvasElement} surface
 * @param {Awaited<ReturnType<typeof import('./pipeline.js').createPipeline>>} pipeline
 */
export function createHistogram(surface, pipeline) {
  const context = surface.getContext('2d');
  const style = getComputedStyle(surface);
  const colours = CHANNEL_COLOURS.map((name) => style.getPropertyValue(name));

  /** The photo being graphed, or null. */
  let shownPhoto = null;
  /** Its latest counts ({ red, green, blue, luminance }), or null until the first count lands. */
  let counts = null;

  const count = latestOnly(async ({ photo, developSettings }) => {
    const counted = await pipeline.histogram(photo, developSettings);
    if (photo !== shownPhoto) return; // the photo was replaced meanwhile
    counts = counted;
    draw();
  });

  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
    surface.width = inlineSize;
    surface.height = blockSize;
    draw();
  }).observe(surface, { box: 'device-pixel-content-box' });

  function draw() {
    const { width, height } = surface;
    context.clearRect(0, 0, width, height);
    if (!counts) return;
    // Added together, overlaps show as yellow, cyan, magenta and grey.
    context.globalCompositeOperation = 'lighter';
    barHeights([counts.red, counts.green, counts.blue]).forEach((heights, i) => {
      context.fillStyle = colours[i];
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
    /** Graphs `photo` through `developSettings`, as soon as the count already running has finished. */
    show(photo, developSettings) {
      if (photo !== shownPhoto) {
        shownPhoto = photo;
        counts = null;
        draw();
      }
      count({ photo, developSettings });
    },
  };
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
