// Loads photos onto the GPU and draws them through their Develop settings. The shaders are in develop.wgsl.
import { ADJUSTMENTS } from './adjustments.js';

const PHOTO_FORMAT = 'rgba8unorm-srgb';
const CANVAS_FORMAT = 'bgra8unorm';
const CANVAS_VIEW_FORMAT = 'bgra8unorm-srgb'; // makes the hardware encode linear values as sRGB
const JPEG_QUALITY = 0.92;
// The guided filter's working size: the smallest mip level whose short side is at least this, or the photo itself.
const SURROUNDINGS_SHORT_SIDE = 256;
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
 * @property {() => void} destroy frees both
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
  const renderPipeline = (entryPoint, format) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, entryPoint, targets: [{ format }] },
    });
  const premultiply = renderPipeline('premultiply', PHOTO_FORMAT);
  const downsample = renderPipeline('downsample', PHOTO_FORMAT);
  const surroundingsPasses = [
    renderPipeline('surroundingsAcross', SUMS_FORMAT),
    renderPipeline('surroundingsDown', SUMS_FORMAT),
    renderPipeline('coefficientsAcross', SUMS_FORMAT),
    renderPipeline('coefficientsDown', SURROUNDINGS_FORMAT),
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

  // Writes the Uniforms, `canvasValues` for the Canvas's numbers before the Develop settings, and returns the bind
  // group entries that developed() in develop.wgsl needs besides the photo and sampler. Submit before writing again.
  function developEntries(photo, developSettings, canvasValues) {
    const adjustments = ADJUSTMENTS.map(({ key }) => developSettings[key]);
    device.queue.writeBuffer(uniforms, 0, new Float32Array([...canvasValues, ...adjustments]));
    return [
      { binding: 2, resource: { buffer: uniforms } },
      { binding: 3, resource: photo.surroundings.createView() },
    ];
  }

  // Runs `pipeline`, which uses the Uniforms: `canvasValues` for the Canvas's numbers before the Develop settings.
  function renderDocument(pipeline, photo, developSettings, canvasValues, target, viewport) {
    const extraEntries = developEntries(photo, developSettings, canvasValues);
    const encoder = device.createCommandEncoder();
    renderPass(encoder, pipeline, photo.texture.createView(), target, { viewport, extraEntries });
    device.queue.submit([encoder.finish()]);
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
      const texture = device.createTexture({ size, format: PHOTO_FORMAT, usage, mipLevelCount });
      const level = (baseMipLevel) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
      const encoder = device.createCommandEncoder();
      renderPass(encoder, premultiply, original.createView(), level(0));
      for (let i = 1; i < mipLevelCount; i++) renderPass(encoder, downsample, level(i - 1), level(i));

      const surroundingsLevel = Math.max(0, Math.floor(Math.log2(Math.min(width, height) / SURROUNDINGS_SHORT_SIDE)));
      const reduced = [Math.max(1, width >> surroundingsLevel), Math.max(1, height >> surroundingsLevel)];
      const [sums, otherSums] = [0, 1].map(() => device.createTexture({ size: reduced, format: SUMS_FORMAT, usage }));
      const surroundings = device.createTexture({ size: reduced, format: SURROUNDINGS_FORMAT, usage });
      // Each pass reads what the one before it wrote.
      const chain = [level(surroundingsLevel), ...[sums, otherSums, sums, surroundings].map((t) => t.createView())];
      surroundingsPasses.forEach((pass, i) => renderPass(encoder, pass, chain[i], chain[i + 1]));
      device.queue.submit([encoder.finish()]);
      original.destroy();
      sums.destroy();
      otherSums.destroy();

      const photo = {
        width,
        height,
        texture,
        surroundings,
        destroy() {
          texture.destroy();
          surroundings.destroy();
        },
      };
      if (await device.popErrorScope()) {
        photo.destroy();
        throw new Error('Out of graphics memory', { cause: { reason: 'out-of-memory' } });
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
      const counts = device.createBuffer({
        size: HISTOGRAM_SIZE,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const readable = device.createBuffer({
        size: HISTOGRAM_SIZE,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const noCheckerboard = new Array(canvasUniformCount).fill(0);
      const entries = [
        { binding: 0, resource: photo.texture.createView() },
        { binding: 1, resource: sampler },
        ...developEntries(photo, developSettings, noCheckerboard),
        { binding: 4, resource: { buffer: counts } },
      ];
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(countHistogram);
      pass.setBindGroup(0, device.createBindGroup({ layout: countHistogram.getBindGroupLayout(0), entries }));
      pass.dispatchWorkgroups(Math.ceil(photo.width / HISTOGRAM_TILE), Math.ceil(photo.height / HISTOGRAM_TILE));
      pass.end();
      encoder.copyBufferToBuffer(counts, 0, readable, 0, HISTOGRAM_SIZE);
      // Submitted before anything is awaited, so the photo may be destroyed meanwhile.
      device.queue.submit([encoder.finish()]);
      try {
        await readable.mapAsync(GPUMapMode.READ);
        const words = new Uint32Array(readable.getMappedRange());
        const channel = (c) =>
          Float64Array.from({ length: HISTOGRAM_BINS }, (_, bin) => {
            const i = 2 * (c * HISTOGRAM_BINS + bin);
            return (words[i + 1] * 2 ** 32 + words[i]) / 255;
          });
        return { red: channel(0), green: channel(1), blue: channel(2), luminance: channel(3) };
      } finally {
        counts.destroy();
        readable.destroy();
      }
    },
  };
}

// The linear-light [r, g, b] of a #rrggbb colour.
function linear(hex) {
  return [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
}
