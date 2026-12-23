// Loads photos onto the GPU and draws them through their Develop settings. The shaders are in develop.wgsl, and those that
// build float photos in demosaic.wgsl, for raws, and finish.wgsl.
import { ADJUSTMENTS, clamp } from './adjustments.js';
import { MIXER_KEYS, MIXER_TABLE_SIZE, colorMixerTable } from './color-mixer.js';
import { inPhoto, toPhoto, turned } from './crop.js';
import { decodeSrgb } from './tiff.js';
import { CURVE_TABLE_SIZE, CURVES, curvesTable, isStraight } from './tone-curve.js';
import { whiteBalance } from './white-balance.js';

const PHOTO_FORMAT = 'rgba8unorm-srgb'; // of the photos that the browser decodes
const FLOAT_PHOTO_FORMAT = 'rgba16float'; // of the others, linear
// The rows of pixels sent to the GPU at once: 128 MB at the widest, as WebGPU drops a write of over 256 MB.
const UPLOAD_ROWS = 1024;
const CANVAS_FORMAT = 'bgra8unorm';
const CANVAS_VIEW_FORMAT = 'bgra8unorm-srgb'; // makes the hardware encode linear values as sRGB
const JPEG_QUALITY = 0.92;
// The surroundings' blur radius for Highlights and Shadows, as a fraction of the photo's short side.
const HIGHLIGHTS_SHADOWS_SCALE = 1 / 40;
const CLARITY_SCALE = 1 / 60;
// The variance, in stops², above which the surroundings keep an edge: about 0.3 stops either way for Highlights and
// Shadows. Clarity's keeps only edges of about a stop, or it would leave most mid-scale detail alone.
const EDGE_VARIANCE = 0.1;
const CLARITY_EDGE_VARIANCE = 1;
// Texture's, small enough for skin and fabric.
const TEXTURE_SCALE = 1 / 300;
// Dehaze's dark channel's, coarser, as haze varies with distance rather than detail.
const DEHAZE_SCALE = 1 / 20;
// The guided filter's least blur radius in pixels of its working size: 1/40 of the 256 px Highlights and Shadows use.
const SURROUNDINGS_RADIUS = 6.4;
// Its sums of squares need more precision than ADR 0001's half floats have. Only kept while the photo opens.
const SUMS_FORMAT = 'rgba32float';
const SURROUNDINGS_FORMAT = 'rgba16float';
const PATCH_SIDE = 5; // how many photo pixels wide and tall the eyedropper's patch is
const GAIN_MAP_WORDS = 18; // the size of demosaic.wgsl's GainMap, in 4 bytes
const HALFWAY_FORMAT = 'rg16float'; // chooseBayerDirection's or estimateXTransGreens' output, only kept while the photo opens
const DETAIL_FORMAT = 'rgba16float'; // the detail pre-pass's copies of the photo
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
 * @property {GPUTexture} claritySurroundings what Clarity compares each pixel with
 * @property {GPUTexture} fineSurroundings what Texture compares each pixel with
 * @property {GPUTexture} darkChannel how hazy Dehaze finds each area (see develop.wgsl)
 * @property {GPUBuffer} haze Dehaze's haze colour, as a uniform
 * @property {object} [defaults] the Develop settings that a Raw photo starts at instead of the usual ones
 * @property {{ xyzToCamera: number[], cameraToSrgb: number[] }} [camera] the matrices of a Raw photo that has colours
 * @property {object} detail the kept copies of the detail pre-pass, `full` size and as `shown` (see detailed())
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

  const shaders = async (file) => device.createShaderModule({ code: await (await fetch(file)).text() });
  const [module, demosaicModule, finishModule] = await Promise.all(['develop.wgsl', 'demosaic.wgsl', 'finish.wgsl'].map(shaders));
  const renderPipeline = (entryPoint, format, constants, fragmentModule = module) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module: fragmentModule, entryPoint, targets: [{ format }], constants },
    });
  // What makes a photo's pixels, and then each of its mips, by the photo's format.
  const photoPasses = {
    [PHOTO_FORMAT]: ['premultiply', 'downsample'].map((entryPoint) => renderPipeline(entryPoint, PHOTO_FORMAT)),
    [FLOAT_PHOTO_FORMAT]: [renderPipeline('finishPhoto', FLOAT_PHOTO_FORMAT, {}, finishModule), renderPipeline('downsample', FLOAT_PHOTO_FORMAT)],
  };
  const rawPipeline = (entryPoint, format = FLOAT_PHOTO_FORMAT) => renderPipeline(entryPoint, format, {}, demosaicModule);
  const developRaw = {
    linear: rawPipeline('developLinear'),
    monochrome: rawPipeline('developMonochrome'),
    bayer: rawPipeline('developBayer'),
    'x-trans': rawPipeline('developXTrans'),
  };
  const bayerDifferences = rawPipeline('developBayerDifferences');
  const bayerDirection = rawPipeline('chooseBayerDirection', HALFWAY_FORMAT);
  const xTransGreens = rawPipeline('estimateXTransGreens', HALFWAY_FORMAT);
  const surroundingsPasses = [
    renderPipeline('surroundingsAcross', SUMS_FORMAT),
    renderPipeline('surroundingsDown', SUMS_FORMAT),
    renderPipeline('coefficientsAcross', SUMS_FORMAT),
    renderPipeline('coefficientsDown', SURROUNDINGS_FORMAT),
  ];
  // Each detail pass, for a copy shrunk from what it reads and for one the same size (see sourcePixel() in develop.wgsl).
  const [reduceNoise, sharpen] = ['reduceNoise', 'sharpen'].map((entryPoint) => ({
    shrunk: renderPipeline(entryPoint, DETAIL_FORMAT),
    sameSize: renderPipeline(entryPoint, DETAIL_FORMAT, { SAME_SIZE: 1 }),
  }));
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
  // The Uniforms struct in develop.wgsl: White balance's matrix as 12 numbers, then the Canvas's 18 (checker colours,
  // visible part, origin, square size, Clipping overlay, sharp pixels), then one per Adjustment, then the photo's width and
  // height, whether the Tone Curve and the Color Mixer are on, and the Crop's 8, padded to a multiple of 16 bytes.
  const canvasUniformCount = 18;
  const uniformsSize = Math.ceil((12 + canvasUniformCount + ADJUSTMENTS.length + 12) / 4) * 16;
  const uniforms = device.createBuffer({ size: uniformsSize, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // The Tone Curve's lookup texture (see curvesTable()), and the curves it was last baked from.
  const toneCurve = device.createTexture({
    dimension: '1d',
    size: [CURVE_TABLE_SIZE],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let bakedCurves = null;
  // The Color Mixer's (see colorMixerTable()), and the Adjustments it was last baked from.
  const colorMixer = device.createTexture({
    dimension: '1d',
    size: [MIXER_TABLE_SIZE],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let bakedMixer = null;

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

  // Fills `texture` with `values`, `samples` per pixel.
  function upload(texture, values, samples) {
    const { width, height } = texture;
    const rowLength = width * samples;
    for (let y = 0; y < height; y += UPLOAD_ROWS) {
      const rows = Math.min(UPLOAD_ROWS, height - y);
      const part = values.subarray(y * rowLength, (y + rows) * rowLength);
      device.queue.writeTexture({ texture, origin: [0, y] }, part, { bytesPerRow: rowLength * values.BYTES_PER_ELEMENT }, [width, rows]);
    }
  }

  // The two buffers of a raw's `gainMaps` in demosaic.wgsl. As a buffer can't be empty, no maps give one map of zeros, which
  // is of neither list.
  function gainMapBuffers(gainMaps) {
    const structs = new Uint32Array(Math.max(gainMaps.length, 1) * GAIN_MAP_WORDS);
    const floats = new Float32Array(structs.buffer);
    const gains = new Float32Array(gainMaps.reduce((count, map) => count + map.gains.length, 0) || 1);
    let first = 0;
    gainMaps.forEach(({ list, topLeft, bottomRight, pitch, planes, points, start, step, mapPlanes, gains: own }, i) => {
      structs.set([...topLeft, ...bottomRight, ...pitch, ...planes, ...points], i * GAIN_MAP_WORDS);
      floats.set([...start, ...step], i * GAIN_MAP_WORDS + 10);
      structs.set([mapPlanes, first, list], i * GAIN_MAP_WORDS + 14);
      gains.set(own, first);
      first += own.length;
    });
    return [structs, gains].map((values) => {
      const buffer = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, values);
      return buffer;
    });
  }

  // Develops a raw, as readRaw() in raw.js gives it, into `target`, a float texture as big as its visible area.
  function buildRaw({ layout, values, pattern, blackSize, black, white, multipliers, gainMaps }, target) {
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
    const samples = values.length / (target.width * target.height);
    const size = [target.width, target.height];
    // Nothing draws into it, but without RENDER_ATTACHMENT the first write clears it through one buffer as big as the whole
    // texture, which fails over 256 MB (a 48 MP ProRAW is 390 MB).
    const sensorUsage = usage | GPUTextureUsage.RENDER_ATTACHMENT;
    const sensor = device.createTexture({ size, format: samples === 4 ? 'rgba16uint' : 'r16uint', usage: sensorUsage });
    upload(sensor, values, samples);
    const blackLevels = device.createTexture({ size: blackSize, format: samples === 4 ? 'rgba32float' : 'r32float', usage });
    upload(blackLevels, new Float32Array(black), samples);
    // The Raw struct in demosaic.wgsl.
    const uniform = new Float32Array(44);
    uniform.set(multipliers);
    uniform.set(pattern, 4);
    uniform[40] = white;
    const levels = device.createBuffer({ size: uniform.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(levels, 0, uniform);
    const encoder = device.createCommandEncoder();
    const gainBuffers = gainMapBuffers(gainMaps);
    const extraEntries = [
      { binding: 2, resource: { buffer: levels } },
      { binding: 3, resource: blackLevels.createView() },
      ...gainBuffers.map((buffer, i) => ({ binding: 5 + i, resource: { buffer } })),
    ];
    let halfway = null;
    if (layout === 'bayer' || layout === 'x-trans') {
      halfway = device.createTexture({ size, format: HALFWAY_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
      if (layout === 'bayer') {
        // `target` holds the first pass's output until the last one draws over it, which saves a texture.
        renderPass(encoder, bayerDifferences, sensor.createView(), target.createView(), { extraEntries });
        renderPass(encoder, bayerDirection, target.createView(), halfway.createView());
      } else {
        renderPass(encoder, xTransGreens, sensor.createView(), halfway.createView(), { extraEntries });
      }
      extraEntries.push({ binding: 4, resource: halfway.createView() });
    }
    renderPass(encoder, developRaw[layout], sensor.createView(), target.createView(), { extraEntries });
    device.queue.submit([encoder.finish()]);
    halfway?.destroy();
    sensor.destroy();
    blackLevels.destroy();
    levels.destroy();
    for (const buffer of gainBuffers) buffer.destroy();
  }

  // Makes the surroundings (see develop.wgsl) of a photo's `texture`, blurred over `scale` of its short side, keeping
  // edges whose variance passes `edgeVariance`, through `passes`. Submit the texture's mips first, as this reads one.
  // The caller destroys the texture this returns.
  function buildSurroundings(texture, scale, edgeVariance = EDGE_VARIANCE, passes = surroundingsPasses) {
    const { width, height } = texture;
    const level = surroundingsLevel(width, height, scale);
    const reduced = [Math.max(1, width >> level), Math.max(1, height >> level)];
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const [sums, otherSums] = [0, 1].map(() => device.createTexture({ size: reduced, format: SUMS_FORMAT, usage }));
    const surroundings = device.createTexture({ size: reduced, format: SURROUNDINGS_FORMAT, usage });
    const blurBuffer = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(blurBuffer, 0, new Float32Array([scale, edgeVariance]));
    const extraEntries = [{ binding: 6, resource: { buffer: blurBuffer } }];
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
    blurBuffer.destroy();
    return surroundings;
  }

  // Reads the `width` × `height` pixels at `origin` ([x, y]) in mip level `mipLevel` of a photo's `texture`. Resolves to them,
  // premultiplied, in rows that may be padded: sRGB-encoded bytes, or linear floats.
  async function readPixels(texture, mipLevel, origin, width, height) {
    const isFloat = texture.format === FLOAT_PHOTO_FORMAT;
    const bytesPerRow = Math.ceil((width * (isFloat ? 8 : 4)) / 256) * 256;
    const readable = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture, mipLevel, origin }, { buffer: readable, bytesPerRow }, [width, height]);
    // Submitted before anything is awaited, so the photo may be destroyed meanwhile.
    device.queue.submit([encoder.finish()]);
    try {
      await readable.mapAsync(GPUMapMode.READ);
      return new (isFloat ? Float16Array : Uint8Array)(readable.getMappedRange().slice(0));
    } finally {
      readable.destroy();
    }
  }

  // Measures Dehaze's haze colour (see hazeColour()) on the mip level of `texture` that its dark channel works on.
  // Resolves to a uniform buffer of it, as linear [r, g, b, 1], which the caller destroys.
  async function measureHaze(texture) {
    const level = surroundingsLevel(texture.width, texture.height, DEHAZE_SCALE);
    const [width, height] = [Math.max(1, texture.width >> level), Math.max(1, texture.height >> level)];
    const values = await readPixels(texture, level, [0, 0], width, height);
    const colour = hazeColour(values, width, height, values.length / height);
    const haze = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(haze, 0, new Float32Array([...colour, 1]));
    return haze;
  }

  // Writes the Uniforms, `canvasValues` for the Canvas's numbers before the Develop settings, and returns the bind
  // group entries that developed() in develop.wgsl needs besides the photo and sampler. Submit before writing again.
  function developEntries(photo, crop, developSettings, canvasValues) {
    const adjustments = ADJUSTMENTS.map(({ key }) => developSettings[key]);
    const curves = Object.fromEntries(CURVES.map(({ key }) => [key, developSettings[key]]));
    const curveOn = !Object.values(curves).every(isStraight);
    const mixer = MIXER_KEYS.map((key) => developSettings[key]);
    const mixerOn = mixer.some((value) => value !== 0);
    const { width, height } = turned(photo, crop);
    const cropValues = [2 * crop.x - width, 2 * crop.y - height, crop.width, crop.height, ...toPhoto(crop)];
    const balance = paddedRows(whiteBalance(photo, developSettings));
    const values = [...balance, ...canvasValues, ...adjustments, photo.width, photo.height, +curveOn, +mixerOn, ...cropValues];
    device.queue.writeBuffer(uniforms, 0, new Float32Array(values));
    // Baked only when a curve changes; the queue keeps each submission's table in order with the uniforms.
    const key = JSON.stringify(curves);
    if (curveOn && key !== bakedCurves) {
      device.queue.writeTexture({ texture: toneCurve }, curvesTable(curves), {}, [CURVE_TABLE_SIZE]);
      bakedCurves = key;
    }
    if (mixerOn && mixer.join() !== bakedMixer) {
      device.queue.writeTexture({ texture: colorMixer }, colorMixerTable(developSettings), {}, [MIXER_TABLE_SIZE]);
      bakedMixer = mixer.join();
    }
    return [
      { binding: 2, resource: { buffer: uniforms } },
      { binding: 3, resource: photo.surroundings.createView() },
      { binding: 7, resource: photo.claritySurroundings.createView() },
      { binding: 8, resource: photo.fineSurroundings.createView() },
      { binding: 9, resource: photo.darkChannel.createView() },
      { binding: 10, resource: { buffer: photo.haze } },
      { binding: 11, resource: toneCurve.createView() },
      { binding: 12, resource: colorMixer.createView() },
    ];
  }

  // The detail pre-pass (see develop.wgsl). Encodes a copy of the whole `photo`, `size` ([w, h]) big, cleaned while Noise
  // reduction is on, then a sharpened copy of that while Sharpening is. Returns the last one, or the photo's own texture,
  // as `source`, for the develop step to read in its place. Reads the Uniforms, so write them before submitting.
  // The photo keeps the last copy until a Detail setting or the size changes, as making it takes longer than all the
  // rest of a frame: one at full size, for the Histogram, the RGB readout, Export and a zoomed Canvas, and one for a
  // Canvas that shows it smaller. They hold what's outside the Crop too, so dragging its frame doesn't make new ones.
  // `spent` are the other copies, for the caller to destroy once submitted. `memoryError` resolves to an error if the
  // GPU had no room for the copy, or to null.
  function detailed(encoder, photo, developSettings, size) {
    const { noiseReductionLuminance, noiseReductionColor, sharpeningAmount, sharpeningRadius } = developSettings;
    const passes = [];
    if (noiseReductionLuminance || noiseReductionColor) passes.push(reduceNoise);
    if (sharpeningAmount) passes.push(sharpen);
    if (passes.length === 0) {
      freeDetail(photo);
      return { source: photo.texture, spent: [], memoryError: null };
    }
    const slot = size[0] === photo.width && size[1] === photo.height ? 'full' : 'shown';
    const key = [...size, noiseReductionLuminance, noiseReductionColor, sharpeningAmount, sharpeningRadius].join();
    if (photo.detail[slot]?.key === key) return { ...photo.detail[slot], spent: [] };
    freeDetail(photo, [slot]);
    device.pushErrorScope('out-of-memory');
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const extraEntries = [{ binding: 2, resource: { buffer: uniforms } }];
    const copies = [];
    let source = photo.texture;
    for (const { shrunk, sameSize } of passes) {
      const copy = device.createTexture({ size, format: DETAIL_FORMAT, usage });
      const pipeline = source.width === copy.width && source.height === copy.height ? sameSize : shrunk;
      renderPass(encoder, pipeline, source.createView(), copy.createView(), { extraEntries });
      copies.push(copy);
      source = copy;
    }
    const kept = { key, source: copies.pop(), memoryError: device.popErrorScope() };
    photo.detail[slot] = kept;
    // A copy without memory can't be drawn from, so the next frame tries again.
    kept.memoryError.then((error) => {
      if (error && photo.detail[slot] === kept) freeDetail(photo, [slot]);
    });
    return { ...kept, spent: copies };
  }

  function freeDetail(photo, slots = ['full', 'shown']) {
    for (const slot of slots) {
      photo.detail[slot]?.source.destroy();
      delete photo.detail[slot];
    }
  }

  // Runs `pipeline`, which uses the Uniforms: `canvasValues` for the Canvas's numbers before the Develop settings. The
  // detail pre-pass works at `size` ([w, h]). Returns its `memoryError` (see detailed()).
  function renderDocument(pipeline, photo, crop, developSettings, canvasValues, target, size, viewport) {
    const extraEntries = developEntries(photo, crop, developSettings, canvasValues);
    const encoder = device.createCommandEncoder();
    const { source, spent, memoryError } = detailed(encoder, photo, developSettings, size);
    renderPass(encoder, pipeline, source.createView(), target, { viewport, extraEntries });
    device.queue.submit([encoder.finish()]);
    for (const copy of spent) copy.destroy();
    return memoryError;
  }

  // Runs `pipeline` over `crop` of `photo` through `developSettings` in `workgroups` ([x, y]), with `canvasValues` for the
  // Canvas's numbers. It writes `size` bytes to binding `binding`, which this resolves to.
  async function compute(pipeline, photo, crop, developSettings, canvasValues, workgroups, binding, size) {
    // The pre-pass's copies are bigger than the photo's own texture; if they don't fit, the GPU skips the work and the
    // result would read as zeros, so fail instead.
    device.pushErrorScope('out-of-memory');
    const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readable = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    const detail = detailed(encoder, photo, developSettings, [photo.width, photo.height]);
    const entries = [
      { binding: 0, resource: detail.source.createView() },
      { binding: 1, resource: sampler },
      ...developEntries(photo, crop, developSettings, canvasValues),
      { binding, resource: { buffer: output } },
    ];
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(...workgroups);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readable, 0, size);
    // Submitted before anything is awaited, so the photo may be destroyed meanwhile.
    device.queue.submit([encoder.finish()]);
    for (const copy of detail.spent) copy.destroy();
    // Popped before anything is awaited, so it holds only this call's errors, not those of another running meanwhile.
    const memoryError = device.popErrorScope();
    try {
      await readable.mapAsync(GPUMapMode.READ);
      if ((await memoryError) || (await detail.memoryError)) throw new Error('Out of graphics memory', { cause: { reason: 'out-of-memory' } });
      return readable.getMappedRange().slice(0);
    } finally {
      output.destroy();
      readable.destroy();
    }
  }

  // Runs readPixel in develop.wgsl on the pixel at (x, y), counted like the x and y of `crop`. Resolves to its 8 numbers.
  async function readout(photo, crop, developSettings, x, y) {
    const values = new Array(canvasUniformCount).fill(0);
    values.splice(12, 2, x - crop.x, y - crop.y); // the origin: after the two checker colours and the visible part
    return new Float32Array(await compute(readPixel, photo, crop, developSettings, values, [1, 1], 5, 32));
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

    /** The most pixels a photo can have per side. */
    maxSide: maxTextureDimension2D,

    /**
     * Makes a Photo, which the caller must destroy(), of what decode() gives. If the GPU can't hold it, the error's `cause`
     * is { reason: 'too-large', limit } or { reason: 'out-of-memory' }.
     * @returns {Promise<Photo>}
     */
    async load(decoded) {
      const { pixels, layout, matrix, orientation = 1, defaults, camera } = decoded; // a bitmap has none of these, and is upright already
      const storedSize = [decoded.width, decoded.height];
      const size = orientation >= 5 ? storedSize.toReversed() : storedSize; // turned a quarter
      const [width, height] = size;
      // shortcut: no tiling for huge images, upgrade when RAW or panoramas need it.
      if (Math.max(width, height) > maxTextureDimension2D) {
        decoded.close?.();
        throw new Error('Photo too large', { cause: { reason: 'too-large', limit: maxTextureDimension2D } });
      }
      // The GPU reports running out of memory through this scope instead of throwing.
      device.pushErrorScope('out-of-memory');
      const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
      const format = matrix ? FLOAT_PHOTO_FORMAT : PHOTO_FORMAT;
      const original = device.createTexture({ size: storedSize, format, usage: usage | GPUTextureUsage.COPY_DST });
      let finish = null;
      if (matrix) {
        if (layout) buildRaw(decoded, original);
        else upload(original, pixels, 4);
        // The Finish struct in finish.wgsl. A matrix with nothing negative keeps every colour inside Rec.709, so there the
        // purest ones, on its edge, can stay as pure as in a PNG.
        const compress = matrix.some((value) => value < 0);
        finish = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(finish, 0, new Float32Array([...paddedRows(matrix), orientation, +compress]));
      } else {
        device.queue.copyExternalImageToTexture({ source: decoded }, { texture: original }, storedSize);
        decoded.close();
      }

      const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
      const texture = device.createTexture({
        size,
        format,
        usage: usage | GPUTextureUsage.COPY_SRC, // for readPixels()
        mipLevelCount,
      });
      const level = (baseMipLevel) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
      const encoder = device.createCommandEncoder();
      const [build, downsample] = photoPasses[format];
      const extraEntries = finish ? [{ binding: 2, resource: { buffer: finish } }] : [];
      renderPass(encoder, build, original.createView(), level(0), { extraEntries });
      for (let i = 1; i < mipLevelCount; i++) renderPass(encoder, downsample, level(i - 1), level(i));
      device.queue.submit([encoder.finish()]);
      original.destroy();
      finish?.destroy();

      const surroundings = buildSurroundings(texture, HIGHLIGHTS_SHADOWS_SCALE);
      const claritySurroundings = buildSurroundings(texture, CLARITY_SCALE, CLARITY_EDGE_VARIANCE);
      const fineSurroundings = buildSurroundings(texture, TEXTURE_SCALE);
      const darkChannel = buildSurroundings(texture, DEHAZE_SCALE, EDGE_VARIANCE, darkChannelPasses);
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
        claritySurroundings,
        fineSurroundings,
        darkChannel,
        haze,
        defaults,
        camera,
        detail: {},
        destroy() {
          freeDetail(photo);
          texture.destroy();
          surroundings.destroy();
          claritySurroundings.destroy();
          fineSurroundings.destroy();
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
     * Draws the part `area` ({ x, y, width, height }, in photo pixels like `crop`) of `photo` into `context` through
     * `developSettings`, over a checkerboard of `checker.size`-px squares, marking the Clipping that `clippingOverlay`
     * ({ shadows, highlights }) says. What's outside `crop` is darkened and never marked. `rect` ({ x, y, w, h } in device
     * px) is where all of `area` goes, which may reach past the Canvas. `sharp` shows photo pixels as squares instead of
     * blending them. `pinching` draws a photo shown smaller from the full-size Detail copy, which the Histogram keeps up to
     * date, as making one for each size on the way lags.
     */
    draw(context, photo, crop, developSettings, area, { x, y, w, h }, sharp, checker, clippingOverlay, pinching = false) {
      // Only the part on the Canvas, as the GPU can't draw into a viewport as big as a large photo at 400%.
      const [left, top] = [Math.max(x, 0), Math.max(y, 0)];
      const visibleW = Math.min(x + w, context.canvas.width) - left;
      const visibleH = Math.min(y + h, context.canvas.height) - top;
      const [scaleX, scaleY] = [area.width / w, area.height / h]; // photo px per device px
      const visible = [
        area.x - crop.x + (left - x) * scaleX,
        area.y - crop.y + (top - y) * scaleY,
        visibleW * scaleX,
        visibleH * scaleY,
      ];
      const { shadows, highlights } = clippingOverlay;
      const values = [...linear(checker.light), 1, ...linear(checker.dark), 1, ...visible, x, y, checker.size, +shadows, +highlights, +sharp];
      const target = context.getCurrentTexture().createView({ format: CANVAS_VIEW_FORMAT });
      // The pre-pass at the size shown, but never past the photo's own.
      const fullSize = [photo.width, photo.height];
      const shownSide = (side, scale) => Math.max(1, Math.min(Math.round(side / scale), side));
      const scales = crop.turns % 2 ? [scaleY, scaleX] : [scaleX, scaleY];
      const size = pinching ? fullSize : fullSize.map((side, i) => shownSide(side, scales[i]));
      if (size.join() === fullSize.join()) freeDetail(photo, ['shown']); // no longer in use
      renderDocument(develop, photo, crop, developSettings, values, target, size, [left, top, visibleW, visibleH]);
    },

    /**
     * Renders `crop` of `photo` through `developSettings` at full resolution. Resolves to the bytes of an image file of
     * `type`, 'image/jpeg' or 'image/png'. If the GPU runs out of memory, the error's `cause` is { reason: 'out-of-memory' }.
     */
    async export(photo, crop, developSettings, type) {
      const surface = new OffscreenCanvas(crop.width, crop.height);
      device.pushErrorScope('out-of-memory');
      const context = configure(surface);
      const target = context.getCurrentTexture().createView();
      const noCheckerboard = new Array(canvasUniformCount).fill(0);
      const size = [photo.width, photo.height];
      const detailError = renderDocument(exportPipelines[type], photo, crop, developSettings, noCheckerboard, target, size);
      // Both start before anything is awaited, while the canvas still holds what was drawn.
      const [memoryError, file] = await Promise.allSettled([
        device.popErrorScope(),
        surface.convertToBlob({ type, quality: JPEG_QUALITY }),
      ]);
      context.unconfigure(); // frees the canvas's GPU memory now, not when it's garbage collected
      if (memoryError.value || (await detailError)) throw new Error('Out of graphics memory', { cause: { reason: 'out-of-memory' } });
      if (file.status === 'rejected') throw file.reason;
      return new Uint8Array(await file.value.arrayBuffer());
    },

    /**
     * Counts every pixel of `crop` of `photo` through `developSettings`, at full resolution and as sRGB levels like an
     * Export, each by its alpha. Resolves to { red, green, blue, luminance }, each 256 counts from black to white.
     */
    async histogram(photo, crop, developSettings) {
      const noCheckerboard = new Array(canvasUniformCount).fill(0);
      const workgroups = [Math.ceil(crop.width / HISTOGRAM_TILE), Math.ceil(crop.height / HISTOGRAM_TILE)];
      const words = new Uint32Array(
        await compute(countHistogram, photo, crop, developSettings, noCheckerboard, workgroups, 4, HISTOGRAM_SIZE),
      );
      const channel = (c) =>
        Float64Array.from({ length: HISTOGRAM_BINS }, (_, bin) => {
          const i = 2 * (c * HISTOGRAM_BINS + bin);
          return (words[i + 1] * 2 ** 32 + words[i]) / 255;
        });
      return { red: channel(0), green: channel(1), blue: channel(2), luminance: channel(3) };
    },

    /**
     * Reads the pixel at (x, y), counted like the x and y of `crop`, through `developSettings`, as an Export of `crop`
     * writes it. Resolves to its [red, green, blue, alpha] levels, 0 to 255.
     */
    // shortcut: a semi-transparent pixel's colour can be a level off the PNG's, which rounds it premultiplied.
    async pixel(photo, crop, developSettings, x, y) {
      const read = await readout(photo, crop, developSettings, x, y);
      return Array.from(read.subarray(0, 4), (value) => Math.round(Math.min(Math.max(value, 0), 1) * 255));
    },

    /**
     * What the Color Mixer receives for the pixel at (x, y), counted like the x and y of `crop`: resolves to its linear
     * [red, green, blue], past 1 where a later step clips it.
     */
    // shortcut: one pixel, so in strong noise its hue can be off; average a patch if users' drags hit the wrong Color range.
    async mixerInput(photo, crop, developSettings, x, y) {
      return [...(await readout(photo, crop, developSettings, x, y)).subarray(4, 7)];
    },

    /**
     * Reads the 5 × 5 of the photo's own pixels around the one at (x, y), counted like the x and y of `crop`, before any
     * Develop settings. At its edges they're the nearest ones inside it. Resolves to them as premultiplied linear
     * [red, green, blue, alpha].
     */
    async patch(photo, crop, x, y) {
      const [width, height] = [photo.width, photo.height].map((side) => Math.min(side, PATCH_SIDE));
      const [middleX, middleY] = inPhoto(crop, photo, x, y);
      const left = clamp({ min: 0, max: photo.width - width }, middleX - (PATCH_SIDE >> 1));
      const top = clamp({ min: 0, max: photo.height - height }, middleY - (PATCH_SIDE >> 1));
      const values = await readPixels(photo.texture, 0, [left, top], width, height);
      const rowLength = values.length / height;
      return Array.from({ length: width * height }, (_, i) => {
        const at = Math.floor(i / width) * rowLength + (i % width) * 4;
        const pixel = [...values.subarray(at, at + 4)];
        return values instanceof Uint8Array ? pixel.map((level, c) => (c < 3 ? SRGB_LEVELS[level] : level / 255)) : pixel;
      });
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
 * reduced mip level's pixels, that is those whose darkest channel is brightest. `values` are the level's premultiplied
 * pixels, `width` × `height` in rows of `rowLength` values: sRGB-encoded bytes, or linear floats. Transparent pixels don't
 * count; with none opaque it is white.
 */
export function hazeColour(values, width, height, rowLength) {
  const isBytes = values instanceof Uint8Array;
  const colours = new Float32Array(width * height * 3);
  const darkest = new Float32Array(width * height);
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * rowLength + x * 4;
      const alpha = isBytes ? values[i + 3] / 255 : values[i + 3];
      if (alpha === 0) continue;
      for (let c = 0; c < 3; c++) colours[count * 3 + c] = (isBytes ? SRGB_LEVELS[values[i + c]] : values[i + c]) / alpha;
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

// A 3 × 3 matrix's rows as a uniform mat3x3f's columns, which are 4 numbers apart.
function paddedRows(matrix) {
  return [0, 3, 6].flatMap((row) => [...matrix.slice(row, row + 3), 0]);
}

// The linear-light [r, g, b] of a #rrggbb colour.
function linear(hex) {
  return [1, 3, 5].map((i) => decodeSrgb(parseInt(hex.slice(i, i + 2), 16) / 255));
}

// The linear value of each 8-bit sRGB level.
const SRGB_LEVELS = Float32Array.from({ length: 256 }, (_, level) => decodeSrgb(level / 255));
