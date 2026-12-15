# Plan 0002: Adjustments MVP

The first editing version of OpenLR. The **Document** is rendered on the GPU through its **Develop settings**, and the **Inspector** gets five **Adjustments**, each a slider plus a number box. Terms follow [CONTEXT.md](../../CONTEXT.md). The stack decision is [ADR 0001](../adr/0001-gpu-pipeline-in-electron.md).

## Goals

- Moving a slider or typing a value re-renders the Document live, on the GPU.
- Five Adjustments in three groups: White balance (Temp, Tint), Tone (Exposure, Contrast), Presence (Saturation).
- Controls are greyed out until a Document is open.

## Out of scope

The Sidecar (edits are lost when the app closes or another photo opens), Export, camera RAW, collapsible groups, before/after comparison, a histogram, undo/redo, a CPU or WebGL2 fallback, and wide-gamut working spaces.

## Adjustments

Every value is a whole number. Develop settings are a plain object, e.g. `{ temp: 0, tint: 0, exposure: 0, contrast: 0, saturation: 0 }`.

| Group | Adjustment | Key | Range | Default | Shown as | Track |
|---|---|---|---|---|---|---|
| White balance | Temp | `temp` | −100…+100 | 0 | `-12`, `0`, `+12` | muted blue → yellow |
| | Tint | `tint` | −100…+100 | 0 | same | muted green → magenta |
| Tone | Exposure | `exposure` | −500…+500 | 0 | `-1.25`, `0.00`, `+1.25` (stops) | grey |
| | Contrast | `contrast` | −100…+100 | 0 | same as Temp | grey |
| Presence | Saturation | `saturation` | −100…+100 | 0 | same as Temp | muted grey → colour |

The order of this table is the order the Adjustments are applied in, and the order they appear in the Inspector.

## Module layout

```
src/renderer/adjustments.js   pure: the definitions above, and parse/format/clamp (unit-tested)
src/renderer/inspector.js     builds the Adjustment controls from the definitions; reports changes
src/renderer/pipeline.js      WebGPU: device, textures, uniforms, the render pass
src/renderer/develop.wgsl     the shader: white balance → exposure → contrast → saturation → display
src/renderer/renderer.js      wiring: open flow, Develop settings, redraw on change and resize
```

`adjustments.js` is the single source of truth: the Inspector is built from it, and the pipeline packs the uniform buffer in its order. Adding an Adjustment means one entry there plus one step in the shader.

## The GPU pipeline (`pipeline.js`, `develop.wgsl`)

**Start-up.** `navigator.gpu.requestAdapter()` then `requestDevice()`. If either fails, the Canvas shows "This computer's graphics aren't supported. OpenLR needs WebGPU." in place of the empty state, and the Open button and menu item do nothing. The `#document-canvas` element switches from a 2D context to a `webgpu` context: `bgra8unorm` with an `-srgb` view format, so the hardware converts linear values to sRGB on output, and `alphaMode: 'premultiplied'`, so the Canvas background shows through outside the Document.

**Loading a Document.**
- Decode with `createImageBitmap(blob, { premultiplyAlpha: 'none' })`. The default colour conversion turns an embedded profile (e.g. Display P3) into sRGB. Decode failures go through the existing open-error path.
- Copy it into an `rgba8unorm-srgb` texture with `copyExternalImageToTexture`, so sampling returns linear-light values. A pass then premultiplies alpha in linear light, so the hidden colour of transparent pixels doesn't bleed into edges when scaling.
- Generate a mip chain (a small blit pass per level), so heavy downscaling to screen size doesn't alias.
- A photo bigger than the device's `maxTextureDimension2D` (16384 on the test Mac) is rejected through the same open-error dialog. `shortcut: no tiling for huge images, upgrade when RAW or panoramas need it.`

**Rendering.** One render pass, triggered by a slider change, a typed value, a resize or a new Document, and coalesced to one per animation frame:
- The fit rect from `fit()` is snapped to device pixels, as today, and used as the viewport. The rest of the Canvas is cleared to transparent.
- A full-viewport triangle runs `develop.wgsl`'s fragment shader, which samples the source texture with trilinear filtering, divides out the premultiplied alpha and applies, in order:
  1. **White balance**: per-channel gains in linear RGB, normalised so luminance doesn't change. Temp `t = temp/100` gives `(1 + 0.25t, 1, 1 − 0.25t)`; Tint `s = tint/100` gives `(1 + 0.1s, 1 − 0.2s, 1 + 0.1s)`. `shortcut: approximate gains, upgrade to a chromatic-adaptation transform with real Kelvin values when RAW lands.`
  2. **Exposure**: `rgb *= exp2(exposure / 100)`.
  3. **Contrast**: a power curve on luminance around mid-grey (0.18), `L' = 0.18 · (L / 0.18)^k` with `k = exp2(contrast / 100)`, applied as `rgb *= L' / L` so hue is kept.
  4. **Saturation**: `rgb = mix(vec3(L), rgb, 1 + saturation / 100)`, with Rec.709 luminance.
  5. **Display**: clamp to 0…1, then composite over the checkerboard. The checkerboard moves into the shader: 8 CSS px squares measured from the Document's corner, colours from the `--checker-*` tokens passed in as uniforms.
- All maths is `f32` in the shader, which is more precision than the 16-bit float the ADR asks for.
- The Develop settings, the checker colours, the square size in device pixels and the rect go in one uniform buffer, written with `queue.writeBuffer` on each change.

## The Inspector (`inspector.js`)

- The groups sit inside a `<fieldset>` with each group's heading (Inspector heading style).
- Each Adjustment is a row: label on the left, number box on the right, and a full-width `<input type="range">` below.
- The number box is `<input type="text" inputmode="decimal">`, so it can show `+1.25`, with `aria-label` "Exposure value" and so on.

**Behaviour.**
- **Slider:** `input` events update the Develop settings and the number box immediately.
- **Number box:** Enter or `blur` parses and clamps the value, then updates the settings and the slider. Invalid text reverts to the current value. Arrow Up and Down step by 1 (0.01 for Exposure), Shift+arrow by 10 (0.10 for Exposure).
- **Reset:** double-clicking the label or the slider sets the Adjustment back to its default.
- **New Document:** opening a different Document resets all Adjustments to their defaults.
- **Disabled:** until a Document is open, the `<fieldset>` is `disabled`. That natively takes every input out of the Tab order and blocks input. CSS gives `fieldset:disabled` `opacity: 0.4` and turns hover effects off. The "Open an image to start editing" message stays above the groups and is hidden once a Document is open.

**Styling** (STYLE.md tokens throughout):
- Slider tracks are 4px tall, rounded and `--border` coloured, with a 12px `--text` thumb.
- Temp, Tint and Saturation tracks use muted gradients from new tokens: `--track-temp`, `--track-tint`, `--track-saturation`.
- Rows are 8px apart and groups 16px apart. The number box is 56px wide, right-aligned, on `--canvas-bg` with a 1px `--border` outline.
- The `:focus-visible` ring applies to sliders and boxes.

**STYLE.md** gets the exception "Colour is allowed only as a muted functional hint on Adjustment slider tracks", plus the new tokens and the Adjustment row component.

## `adjustments.js` (pure)

- `ADJUSTMENTS`: the definitions table (key, label, group, min, max, default, step, decimals).
- `defaultDevelopSettings()`.
- `clamp(def, value)`.
- `format(def, value)` gives `+12`, `-12` or `0` (and `+1.25` or `0.00` for Exposure).
- `parse(def, text)` returns a whole number or `null`. It accepts `12`, `+12`, `-12` and, for Exposure, `1.25` or `+1.25`, and it trims spaces.

## Tests

**Unit (`node:test`), `tests/unit/adjustments.test.js`:**
- `format` and `parse` round-trip for every Adjustment, including signs, zero and Exposure decimals (`"+1.25"` ↔ 125).
- `parse` rejects junk (`""`, `"abc"`, `"1.2.3"`).
- `clamp` pins values to each range.

**E2E (Playwright):**
- A new fixture `patches.png` (opaque, 400×300) holds four flat patches: mid-grey (sRGB 119), white, saturated red and saturated blue.
- Reading pixels changes. A WebGPU canvas can't be read with `getImageData`, so the pixel helpers (`canvasPixel`, `documentLayout`, `rowRuns`) read from a Playwright screenshot of the Canvas, decoded in the page. That checks what the user actually sees, and the existing tests keep their assertions.
- New tests:
  - Before a Document is open, the Adjustment controls are visible but disabled and can't be reached with Tab.
  - After opening, they're enabled at their defaults.
  - **Exposure** +1.00, set by typing in the box: the grey patch gets brighter, and the slider moves to match.
  - **Saturation** −100, set with the slider: the red patch turns grey (r ≈ g ≈ b), and the box shows `-100`.
  - **Temp** +100 makes the white patch warmer (r > b). **Tint** +100 lowers green below red and blue.
  - **Contrast** +100 increases the brightness gap between the grey and white patches.
  - The number box clamps `999` to `+100`, and arrow and Shift+arrow keys step correctly.
  - Double-clicking a slider resets it to its default and re-renders.
  - Opening another Document resets all Adjustments.
  - Without WebGPU (stub `navigator.gpu` as undefined before load), the unsupported message shows.

## Build order

1. `adjustments.js` with unit tests.
2. Move the Canvas to WebGPU: device start-up, the unsupported message, texture upload with mips, and drawing the Document plus checkerboard in the shader with no Adjustments yet. Switch the test pixel helpers to screenshots, and keep all existing e2e tests green.
3. The Inspector controls built from the definitions, and the disabled state.
4. Exposure end to end: uniform, shader step, control, e2e test.
5. Contrast, Saturation, Temp and Tint, each with its e2e test.
6. Number-box keyboard behaviour, reset by double-click, and reset on a new Document.
7. Track gradients and STYLE.md updates. Visual check per CLAUDE.md.

## Done when

- `npm test` and `npm run test:e2e` pass, including the new tests.
- Dragging any slider updates the photo smoothly on a 24-megapixel JPEG.
- A visual check of the Inspector, in both the disabled and enabled states, and of each Adjustment's effect on a real photo shows no visual bugs.
