// Loads photos onto the GPU and draws them through their Develop settings. The shaders are in develop.wgsl.
import { ADJUSTMENTS } from './adjustments.js';

const PHOTO_FORMAT = 'rgba8unorm-srgb';
const CANVAS_FORMAT = 'bgra8unorm';
const CANVAS_VIEW_FORMAT = 'bgra8unorm-srgb'; // makes the hardware encode linear values as sRGB
const JPEG_QUALITY = 0.92;
// The surroundings' blur radius for Highlights and Shadows, as a fraction of the photo's short side.
const HIGHLIGHTS_SHADOWS_SCALE = 1 / 40;
// Dehaze's dark channel's, coarser, as haze varies with distance rather than detail.
const DEHAZE_SCALE = 1 / 20;
// The guided filter's least blur radius in pixels of its working size: 1/40 of the 256 px Highlights and Shadows use.
const SURROUNDINGS_RADIUS = 6.4;
// Its sums of squares need more precision than ADR 0001's half floats have. Only kept while the photo opens.
const SUMS_FORMAT = 'rgba32float';
const SURROUNDINGS_FORMAT = 'rgba16float';
// The Histogram's 4 channels × 256 bins, each a 64-bit count in two 32-bit words, in pixels × 255.
const HISTOGRAM_BINS = 256;
const HISTOGRAM_SIZE = 4 * HISTOGRAM_BINS * 2 * 4;
const HISTOGRAM_TILE = 64; // the side of the square each workgroup counts

/**
 * @typedef {object} Photo A photo on the GPU, in pixels as big as its file's.
 * @property {number} width
 * @property {number} height
 * @property {GPUTexture} texture its premultiplied pixels, with mips
 * @property {GPUTexture} surroundings what Highlights and Shadows compare each pixel with (see develop.wgsl)
 * @property {GPUTexture} darkChannel how hazy Dehaze finds each area (see develop.wgsl)
 * @property {GPUBuffer} haze Dehaze's haze colour, as a uniform
 * @property {() => void} destroy frees them all
 */

/** Starts WebGPU. Resolves to null if this computer doesn't support it. */
export async function createPipeline() {
  const adapter = await navigator.gpu?.requestAdapter();
  // Devices get a low default texture limit unless the adapter's real one is asked for.
  const maxTextureDimension2D = adapter?.limits.maxTextureDimension2D;
  const device = await adapter?.requestDevice({ requiredLimits: { maxTextureDimension2D } }).catch(() => null);
  if (!device) return null;
  // shortcut: a lost device (e.g. a GPU driver reset) stops drawing until restart, upgrade if users hit it.

  const code = await (await fetch('develop.wgsl')).text();
  const module = device.createShaderModule({ code });
  const renderPipeline = (entryPoint, format, constants) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, entryPoint, targets: [{ format }], constants },
    });
  const premultiply = renderPipeline('premultiply', PHOTO_FORMAT);
  const downsample = renderPipeline('downsample', PHOTO_FORMAT);
  const surroundingsPasses = [
    renderPipeline('surroundingsAcross', SUMS_FORMAT),
    renderPipeline('surroundingsDown', SUMS_FORMAT),
    renderPipeline('coefficientsAcross', SUMS_FORMAT),
    renderPipeline('coefficientsDown', SURROUNDINGS_FORMAT),
  ];
  const darkChannelPasses = [
    renderPipeline('surroundingsAcross', SUMS_FORMAT, { DARK_CHANNEL: 1 }),
    ...surroundingsPasses.slice(1),
  ];
  const develop = renderPipeline('develop', CANVAS_VIEW_FORMAT);
  // JPEG has no transparency, so there the photo goes on white.
  const exportPipelines = {
    'image/jpeg': renderPipeline('exportOnWhite', CANVAS_FORMAT),
    'image/png': renderPipeline('exportTransparent', CANVAS_FORMAT),
  };
  const countHistogram = device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'countHistogram', constants: { HISTOGRAM_TILE } },
  });
  const readPixel = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'readPixel' } });

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  // The Uniforms struct in develop.wgsl: the Canvas's 13 numbers (checker colours, origin, square size, Clipping
  // overlay), then one per Adjustment, padded to a multiple of 16 bytes.
  const canvasUniformCount = 13;
  const uniformsSize = Math.ceil((canvasUniformCount + ADJUSTMENTS.length) / 4) * 16;
  const uniforms = device.createBuffer({ size: uniformsSize, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // Runs `pipeline` from the `source` view into the `target` view, clearing the target outside `viewport`.
  function renderPass(encoder, pipeline, source, target, { viewport, extraEntries = [] } = {}) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: source }, { binding: 1, resource: sampler }, ...extraEntries],
      }),
    );
    if (viewport) pass.setViewport(...viewport, 0, 1);
    pass.draw(3);
    pass.end();
  }

  // Makes the surroundings (see develop.wgsl) of a photo's `texture`, blurred over `scale` of its short side, through
  // `passes`. Submit the texture's mips first, as this reads one. The caller destroys the texture this returns.
  function buildSurroundings(texture, scale, passes = surroundingsPasses) {
    const { width, height } = texture;
    const level = surroundingsLevel(width, height, scale);
    const reduced = [Math.max(1, width >> level), Math.max(1, height >> level)];
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const [sums, otherSums] = [0, 1].map(() => device.createTexture({ size: reduced, format: SUMS_FORMAT, usage }));
    const surroundings = device.createTexture({ size: reduced, format: SURROUNDINGS_FORMAT, usage });
    const scaleBuffer = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(scaleBuffer, 0, new Float32Array([scale]));
    const extraEntries = [{ binding: 6, resource: { buffer: scaleBuffer } }];
    // Each pass reads what the one before it wrote.
    const chain = [
      texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
      ...[sums, otherSums, sums, surroundings].map((t) => t.createView()),
    ];
    const encoder = device.createCommandEncoder();
    passes.forEach((pass, i) => renderPass(encoder, pass, chain[i], chain[i + 1], { extraEntries }));
    device.queue.submit([encoder.finish()]);
    sums.destroy();
    otherSums.destroy();
    scaleBuffer.destroy();
    return surroundings;
  }

  // Measures Dehaze's haze colour (see hazeColour()) on the mip level of `texture` that its dark channel works on.
  // Resolves to a uniform buffer of it, as linear [r, g, b, 1], which the caller destroys.
  async function measureHaze(texture) {
    const level = surroundingsLevel(texture.width, texture.height, DEHAZE_SCALE);
    const [width, height] = [Math.max(1, texture.width >> level), Math.max(1, texture.height >> level)];
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const readable = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture, mipLevel: level }, { buffer: readable, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    try {
      await readable.mapAsync(GPUMapMode.READ);
      const colour = hazeColour(new Uint8Array(readable.getMappedRange()), width, height, bytesPerRow);
      const haze = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(haze, 0, new Float32Array([...colour, 1]));
      return haze;
    } finally {
      readable.destroy();
    }
  }

  // Writes the Uniforms, `canvasValues` for the Canvas's numbers before the Develop settings, and returns the bind
  // group entries that developed() in develop.wgsl needs besides the photo and sampler. Submit before writing again.
  function developEntries(photo, developSettings, canvasValues) {
    const adjustments = ADJUSTMENTS.map(({ key }) => developSettings[key]);
    device.queue.writeBuffer(uniforms, 0, new Float32Array([...canvasValues, ...adjustments]));
    return [
      { binding: 2, resource: { buffer: uniforms } },
      { binding: 3, resource: photo.surroundings.createView() },
      { binding: 7, resource: photo.darkChannel.createView() },
      { binding: 8, resource: { buffer: photo.haze } },
    ];
  }

  // Runs `pipeline`, which uses the Uniforms: `canvasValues` for the Canvas's numbers before the Develop settings.
  function renderDocument(pipeline, photo, developSettings, canvasValues, target, viewport) {
    const extraEntries = developEntries(photo, developSettings, canvasValues);
    const encoder = device.createCommandEncoder();
    renderPass(encoder, pipeline, photo.texture.createView(), target, { viewport, extraEntries });
    device.queue.submit([encoder.finish()]);
  }

  // Runs `pipeline` over `photo` through `developSettings` in `workgroups` ([x, y]), with `canvasValues` for the
  // Canvas's numbers. It writes `size` bytes to binding `binding`, which this resolves to.
  async function compute(pipeline, photo, developSettings, canvasValues, workgroups, binding, size) {
    const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readable = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const entries = [
      { binding: 0, resource: photo.texture.createView() },
      { binding: 1, resource: sampler },
      ...developEntries(photo, developSettings, canvasValues),
      { binding, resource: { buffer: output } },
    ];
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(...workgroups);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readable, 0, size);
    // Submitted before anything is awaited, so the photo may be destroyed meanwhile.
    device.queue.submit([encoder.finish()]);
    try {
      await readable.mapAsync(GPUMapMode.READ);
      return readable.getMappedRange().slice(0);
    } finally {
      output.destroy();
      readable.destroy();
    }
  }

  function configure(surface) {
    const context = surface.getContext('webgpu');
    context.configure({
      device,
      format: CANVAS_FORMAT,
      viewFormats: [CANVAS_VIEW_FORMAT],
      alphaMode: 'premultiplied',
    });
    return context;
  }

  return {
    /** Prepares `surface` (a <canvas>) for drawing. Returns the context that draw() takes. */
    configure,

    /**
     * Decodes an image file's `bytes` into a Photo, which the caller must destroy(). Throws if they can't be decoded.
     * If the GPU can't hold the photo, the error's `cause` is { reason: 'too-large', limit } or
     * { reason: 'out-of-memory' }.
     * @returns {Promise<Photo>}
     */
    async load(bytes) {
      const bitmap = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none' });
      const { width, height } = bitmap;
      // shortcut: no tiling for huge images, upgrade when RAW or panoramas need it.
      if (Math.max(width, height) > maxTextureDimension2D) {
        bitmap.close();
        throw new Error('Photo too large', { cause: { reason: 'too-large', limit: maxTextureDimension2D } });
      }
      // The GPU reports running out of memory through this scope instead of throwing.
      device.pushErrorScope('out-of-memory');
      const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
      const size = [width, height];
      const original = device.createTexture({ size, format: PHOTO_FORMAT, usage: usage | GPUTextureUsage.COPY_DST });
      device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: original }, size);
      bitmap.close();

      const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
      const texture = device.createTexture({
        size,
        format: PHOTO_FORMAT,
        usage: usage | GPUTextureUsage.COPY_SRC, // for measureHaze()
        mipLevelCount,
      });
      const level = (baseMipLevel) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
      const encoder = device.createCommandEncoder();
      renderPass(encoder, premultiply, original.createView(), level(0));
      for (let i = 1; i < mipLevelCount; i++) renderPass(encoder, downsample, level(i - 1), level(i));
      device.queue.submit([encoder.finish()]);
      original.destroy();

      const surroundings = buildSurroundings(texture, HIGHLIGHTS_SHADOWS_SCALE);
      const darkChannel = buildSurroundings(texture, DEHAZE_SCALE, darkChannelPasses);
      // Short of memory, this fails too; the error scope below tells that apart from other failures.
      let haze, hazeError;
      try {
        haze = await measureHaze(texture);
      } catch (error) {
        hazeError = error;
      }

      const photo = {
        width,
        height,
        texture,
        surroundings,
        darkChannel,
        haze,
        destroy() {
          texture.destroy();
          surroundings.destroy();
          darkChannel.destroy();
          haze?.destroy();
        },
      };
      if (await device.popErrorScope()) {
        photo.destroy();
        throw new Error('Out of graphics memory', { cause: { reason: 'out-of-memory' } });
      }
      if (hazeError) {
        photo.destroy();
        throw hazeError;
      }
      return photo;
    },

    /**
     * Draws `photo` into `context` through `developSettings` at `viewport` ([x, y, w, h] in device px), over a
     * checkerboard of `checker.size`-px squares, marking the Clipping that `clippingOverlay` ({ shadows, highlights })
     * says.
     */
    draw(context, photo, developSettings, viewport, checker, clippingOverlay) {
      const [x, y] = viewport;
      const { shadows, highlights } = clippingOverlay;
      const values = [...linear(checker.light), 1, ...linear(checker.dark), 1, x, y, checker.size, +shadows, +highlights];
      const target = context.getCurrentTexture().createView({ format: CANVAS_VIEW_FORMAT });
      renderDocument(develop, photo, developSettings, values, target, viewport);
    },

    /**
     * Renders `photo` through `developSettings` at full resolution. Resolves to the bytes of an image file of `type`,
     * 'image/jpeg' or 'image/png'. If the GPU runs out of memory, the error's `cause` is { reason: 'out-of-memory' }.
     */
    async export(photo, developSettings, type) {
      const surface = new OffscreenCanvas(photo.width, photo.height);
      device.pushErrorScope('out-of-memory');
      const context = configure(surface);
      const target = context.getCurrentTexture().createView();
      const noCheckerboard = new Array(canvasUniformCount).fill(0);
      renderDocument(exportPipelines[type], photo, developSettings, noCheckerboard, target);
      // Both start before anything is awaited, while the canvas still holds what was drawn.
      const [memoryError, file] = await Promise.allSettled([
        device.popErrorScope(),
        surface.convertToBlob({ type, quality: JPEG_QUALITY }),
      ]);
      context.unconfigure(); // frees the canvas's GPU memory now, not when it's garbage collected
      if (memoryError.value) throw new Error('Out of graphics memory', { cause: { reason: 'out-of-memory' } });
      if (file.status === 'rejected') throw file.reason;
      return new Uint8Array(await file.value.arrayBuffer());
    },

    /**
     * Counts every pixel of `photo` through `developSettings`, at full resolution and as sRGB levels like an Export,
     * each by its alpha. Resolves to { red, green, blue, luminance }, each 256 counts from black to white.
     */
    async histogram(photo, developSettings) {
      const noCheckerboard = new Array(canvasUniformCount).fill(0);
      const workgroups = [Math.ceil(photo.width / HISTOGRAM_TILE), Math.ceil(photo.height / HISTOGRAM_TILE)];
      const words = new Uint32Array(
        await compute(countHistogram, photo, developSettings, noCheckerboard, workgroups, 4, HISTOGRAM_SIZE),
      );
      const channel = (c) =>
        Float64Array.from({ length: HISTOGRAM_BINS }, (_, bin) => {
          const i = 2 * (c * HISTOGRAM_BINS + bin);
          return (words[i + 1] * 2 ** 32 + words[i]) / 255;
        });
      return { red: channel(0), green: channel(1), blue: channel(2), luminance: channel(3) };
    },

    /**
     * Reads `photo`'s pixel at (x, y) through `developSettings`, as an Export writes it. Resolves to its
     * [red, green, blue, alpha] levels, 0 to 255.
     */
    // shortcut: a semi-transparent pixel's colour can be a level off the PNG's, which rounds it premultiplied.
    async pixel(photo, developSettings, x, y) {
      const values = new Array(canvasUniformCount).fill(0);
      values.splice(8, 2, x, y); // the origin: after the two checker colours
      const read = new Float32Array(await compute(readPixel, photo, developSettings, values, [1, 1], 5, 16));
      return Array.from(read, (value) => Math.round(Math.min(Math.max(value, 0), 1) * 255));
    },
  };
}

/**
 * The mip level the guided filter works on, for surroundings blurred over `scale` of a `width` × `height` photo's short
 * side: the smallest level on which the blur's radius is still at least SURROUNDINGS_RADIUS pixels, or the photo itself.
 */
export function surroundingsLevel(width, height, scale) {
  return Math.max(0, Math.floor(Math.log2((Math.min(width, height) * scale) / SURROUNDINGS_RADIUS)));
}

/**
 * The haze colour (He, Sun and Tang's atmospheric light), as linear [r, g, b]: the mean of the haziest 0.1% of a
 * reduced mip level's pixels, that is those whose darkest channel is brightest. `bytes` are the level's sRGB-encoded,
 * premultiplied pixels, `width` × `height` in rows of `bytesPerRow`. Transparent pixels don't count; with none opaque
 * it is white.
 */
export function hazeColour(bytes, width, height, bytesPerRow) {
  const colours = new Float32Array(width * height * 3);
  const darkest = new Float32Array(width * height);
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * bytesPerRow + x * 4;
      const alpha = bytes[i + 3] / 255;
      if (alpha === 0) continue;
      for (let c = 0; c < 3; c++) colours[count * 3 + c] = SRGB_LEVELS[bytes[i + c]] / alpha;
      darkest[count] = Math.min(colours[count * 3], colours[count * 3 + 1], colours[count * 3 + 2]);
      count++;
    }
  }
  if (count === 0) return [1, 1, 1];
  // The darkest channel of the least hazy pixel among the haziest 0.1%; ties with it count too.
  const cutOff = darkest.slice(0, count).sort()[count - Math.ceil(count / 1000)];
  const sum = [0, 0, 0];
  let haziest = 0;
  for (let p = 0; p < count; p++) {
    if (darkest[p] < cutOff) continue;
    for (let c = 0; c < 3; c++) sum[c] += colours[p * 3 + c];
    haziest++;
  }
  return sum.map((total) => total / haziest);
}

// The linear-light [r, g, b] of a #rrggbb colour.
function linear(hex) {
  return [1, 3, 5].map((i) => decodeSrgb(parseInt(hex.slice(i, i + 2), 16) / 255));
}

function decodeSrgb(value) {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

// The linear value of each 8-bit sRGB level.
const SRGB_LEVELS = Float32Array.from({ length: 256 }, (_, level) => decodeSrgb(level / 255));
