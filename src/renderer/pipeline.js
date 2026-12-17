// Loads photos onto the GPU and draws them through their Develop settings. The shaders are in develop.wgsl.
import { ADJUSTMENTS } from './adjustments.js';

const PHOTO_FORMAT = 'rgba8unorm-srgb';
const CANVAS_FORMAT = 'bgra8unorm';
const CANVAS_VIEW_FORMAT = 'bgra8unorm-srgb'; // makes the hardware encode linear values as sRGB
const JPEG_QUALITY = 0.92;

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
  const develop = renderPipeline('develop', CANVAS_VIEW_FORMAT);
  // JPEG has no transparency, so there the photo goes on white.
  const exportPipelines = {
    'image/jpeg': renderPipeline('exportOnWhite', CANVAS_FORMAT),
    'image/png': renderPipeline('exportTransparent', CANVAS_FORMAT),
  };

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  // The Uniforms struct in develop.wgsl: the Canvas's 11 numbers (checker colours, origin, square size), then one per
  // Adjustment, padded to a multiple of 16 bytes.
  const canvasUniformCount = 11;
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

  // Runs `pipeline`, which uses the Uniforms: `canvasValues` for the Canvas's numbers before the Develop settings.
  function renderDocument(pipeline, photo, developSettings, canvasValues, target, viewport) {
    const adjustments = ADJUSTMENTS.map(({ key }) => developSettings[key]);
    device.queue.writeBuffer(uniforms, 0, new Float32Array([...canvasValues, ...adjustments]));
    const encoder = device.createCommandEncoder();
    renderPass(encoder, pipeline, photo.createView(), target, {
      viewport,
      extraEntries: [{ binding: 2, resource: { buffer: uniforms } }],
    });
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
     * Decodes an image file's `bytes` into a photo: a texture with mips, which the caller must destroy(). Throws if
     * they can't be decoded. If the GPU can't hold the photo, the error's `cause` is { reason: 'too-large', limit } or
     * { reason: 'out-of-memory' }.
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
      device.queue.submit([encoder.finish()]);
      original.destroy();
      if (await device.popErrorScope()) {
        texture.destroy();
        throw new Error('Out of graphics memory', { cause: { reason: 'out-of-memory' } });
      }
      return texture;
    },

    /**
     * Draws `photo` into `context` through `developSettings` at `viewport` ([x, y, w, h] in device px), over a
     * checkerboard of `checker.size`-px squares.
     */
    draw(context, photo, developSettings, viewport, checker) {
      const [x, y] = viewport;
      const values = [...linear(checker.light), 1, ...linear(checker.dark), 1, x, y, checker.size];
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
  };
}

// The linear-light [r, g, b] of a #rrggbb colour.
function linear(hex) {
  return [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
}
