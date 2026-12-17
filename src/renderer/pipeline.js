// Loads photos onto the GPU and draws them through their Develop settings. The shaders are in develop.wgsl.
import { ADJUSTMENTS } from './adjustments.js';

const PHOTO_FORMAT = 'rgba8unorm-srgb';
const CANVAS_FORMAT = 'bgra8unorm';
const CANVAS_VIEW_FORMAT = 'bgra8unorm-srgb'; // makes the hardware encode linear values as sRGB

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

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  // The Uniforms struct in develop.wgsl: 11 numbers, then one per Adjustment, padded to a multiple of 16 bytes.
  const uniformsSize = Math.ceil((11 + ADJUSTMENTS.length) / 4) * 16;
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

  return {
    /** Prepares `surface` (a <canvas>) for drawing. Returns the context that draw() takes. */
    configure(surface) {
      const context = surface.getContext('webgpu');
      context.configure({
        device,
        format: CANVAS_FORMAT,
        viewFormats: [CANVAS_VIEW_FORMAT],
        alphaMode: 'premultiplied',
      });
      return context;
    },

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
      const adjustments = ADJUSTMENTS.map(({ key }) => developSettings[key]);
      const values = [...linear(checker.light), 1, ...linear(checker.dark), 1, x, y, checker.size, ...adjustments];
      device.queue.writeBuffer(uniforms, 0, new Float32Array(values));
      const encoder = device.createCommandEncoder();
      const target = context.getCurrentTexture().createView({ format: CANVAS_VIEW_FORMAT });
      renderPass(encoder, develop, photo.createView(), target, {
        viewport,
        extraEntries: [{ binding: 2, resource: { buffer: uniforms } }],
      });
      device.queue.submit([encoder.finish()]);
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
