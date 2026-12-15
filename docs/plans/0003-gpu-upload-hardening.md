# Plan 0003: GPU upload errors and rendering tests

Fixes the three findings from the review of ticket #7 (commit `92d0f4d`). Terms follow [CONTEXT.md](../../CONTEXT.md). Do this before ticket #8, which edits the same shader.

## Goals

- A photo that doesn't fit in graphics memory shows an error, and the current Document stays open. Today it is replaced by a blank Canvas.
- The error says why a photo couldn't be opened, instead of calling a good file damaged.
- The tests fail when opening isn't blocked without WebGPU, when premultiplying breaks, when mips break, and when linear light is lost.

## Out of scope

Opening a smaller copy of a photo that doesn't fit, tiling, recovering from a lost GPU device (marked with a `shortcut:` comment in `pipeline.js`), and telling a failed decode caused by low system memory apart from a damaged file.

## Decisions

| Question | Decision |
|---|---|
| Error text | The same dialog, with a separate message per cause |
| Out of graphics memory | Show the error and keep the current Document. No retry |
| Testing out of memory | Fake the GPU's report in an e2e test. This tests our handling, not a real shortage |
| Striped-photo test | Check that the grey is even and close to 188, the linear-light result |
| Commit | One new commit on `feat/adjustments`, not pushed |

The dialog title stays "Couldn't open file". The messages are:

| Cause | Message |
|---|---|
| `out-of-memory` | Couldn't open big.png: there isn't enough graphics memory (VRAM) to show this photo. |
| `too-large` | Couldn't open big.png: the photo is larger than this computer's graphics card (GPU) can show. The limit is 16384 pixels per side. |
| anything else | Couldn't open big.png: the file is damaged or not a supported image. (as today) |

The limit is the device's real `maxTextureDimension2D`.

## Changes

**`src/renderer/pipeline.js`**
- `upload` becomes async. It calls `device.pushErrorScope('out-of-memory')` before creating the textures and awaits `device.popErrorScope()` after the submit.
- If the scope returns an error, it destroys the new texture and throws an error with `cause: { reason: 'out-of-memory' }`.
- The existing size check throws with `cause: { reason: 'too-large', limit: maxTextureDimension2D }`.

**`src/renderer/renderer.js`**
- `await` the upload inside the existing `try`. The current Document is still only replaced after it succeeds.
- Pass `error.cause` to `reportDocumentOpenFailed`. A decode failure has no cause, so it gets today's message.

**`src/preload/preload.js`**
- `reportDocumentOpenFailed(cause)` forwards the cause.

**`src/main/main.js`**
- `document:open-failed` picks the message by `cause?.reason`. The main process still owns all the text and the file name.
- The page's values aren't trusted: an unknown reason, or a `limit` that isn't a whole number, falls back to the "damaged" message.
- The unreadable-file path keeps today's message.

## Tests (`tests/e2e/smoke.spec.js`)

| Test | Checks |
|---|---|
| Out of memory (new) | Open `opaque.jpg`, replace `GPUDevice.prototype.popErrorScope` so it resolves to a `GPUOutOfMemoryError`, then open `large.jpg`. The VRAM message shows, and the title and pixels are still `opaque.jpg`'s |
| Photo larger than the GPU allows (update) | Expects the `too-large` message, with the limit read from the GPU adapter in the page rather than hard-coded |
| Without WebGPU (update) | The stubbed file dialog records its calls, and there are none after File → Open… |
| Hidden colour (new) | `hidden-white.png` shows a clean checkerboard, using the existing `expectCheckerboard()` |
| Stripes (new) | `stripes.png` is an even grey along the centre row, within 5 of 188 |

New fixtures:
- **`hidden-white.png`:** 400×300, laid out like `transparent.png`, with white stored under the fully transparent left half.
- **`stripes.png`:** 6400×4800 greyscale, with alternating 1 px black and white columns. It must be shown at under half size even on a 2× screen, so that only mips are sampled.

The assertions in all other tests stay as they are.

## Build order

1. Write the new and updated tests and fixtures. The out-of-memory and `too-large` tests should fail. The other three should pass, because they guard behaviour that already works.
2. Add the causes through `pipeline.js`, `renderer.js`, `preload.js` and `main.js` until everything passes.
3. Prove the guards work. Break each of these in turn, see its test fail, then restore it:
   - the `if (!pipeline) return;` line in `openDocument`
   - the `premultiply` shader step
   - the mip loop in `upload`
   - linear light (use `rgba8unorm` for the photo textures)
4. Visual check per CLAUDE.md: opaque, transparent and large photos look the same as before, and both new messages read well in the real dialog.
5. Run the full test suite, review, and commit.

## Done when

- `npm test` and `npm run test:e2e` pass.
- Each of the four deliberate breaks in step 3 fails a test.
- A failed open, for any reason, leaves the current Document on the Canvas.
