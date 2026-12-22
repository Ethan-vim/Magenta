# 0003: LibRaw only unpacks Raw photos; the GPU develops them

Date: 2026-12-21
Status: Accepted

## Context

A Raw photo holds what the camera's sensor recorded, not finished pixels. Before it can be shown it needs its black and white levels, a white balance, demosaicing (each sensor pixel recorded one colour, so the other two are filled in from its neighbours) and the camera's colour matrix. ADR 0001 chose LibRaw compiled to WebAssembly for decoding. We considered:

- **LibRaw develops the whole photo on the CPU.** The least code of ours, but on one WebAssembly thread it takes seconds per photo, and every Temp or Tint change would mean developing it again, or faking white balance afterwards.
- **A LibRaw build from npm.** None carries the LibRaw snapshot we need for Nikon HE* and the 2026 cameras, and the one built with threads needs SharedArrayBuffer, which a file:// page doesn't get.
- **LibRaw only unpacks; WGSL shaders do the rest.**

## Decision

- We build LibRaw ourselves: a pinned commit (the 202611 snapshot) compiled with Emscripten, on one thread with SIMD, behind a small C++ wrapper that unpacks a raw and returns its sensor data and metadata. The built files are committed, so nobody else needs Emscripten; we rebuild them by hand to move to a newer LibRaw.
- It runs in a Web Worker in the renderer. Opening another photo ends the Worker.
- Shaders develop the raw once, at open and at full resolution: black and white levels, a DNG's lens-shading map (GainMap), As Shot white balance, clipped highlights made neutral, demosaicing, the camera matrix, gamut compression and turning the photo upright. Bayer sensors use our own algorithm after Menon (2007); Fujifilm X-Trans uses a simpler colour-difference one. The result is a 16-bit float, linear Rec.709 photo, so every Adjustment works on it unchanged.
- Raw photos open flat: no base look, tone curve or BaselineExposure is applied.
- Temp and Tint become one 3×3 colour matrix per pixel in the develop pass, relative to As Shot, so dragging them never demosaics again.
- Raws this can't develop (4-colour sensors, Fujifilm SuperCCD, Sigma Foveon, cameras LibRaw has no colour matrix for, JPEG XL compressed DNGs) are refused with a message that says why.

Checked on 2026-12-21: in Electron 45 (Chromium 156) a module Worker loads from file:// and runs WebAssembly under the app's CSP once it allows `'wasm-unsafe-eval'`. The page is not cross-origin isolated.

## Consequences

- Demosaic quality is ours to keep up. RCD and AMaZE ship in GPL apps, so better algorithms must be written from their papers, not ported into MIT Magenta.
- A new camera needs a newer LibRaw and a rebuild of our WebAssembly files. LibRaw (LGPL or CDDL) stays its own replaceable file, and its licence ships with Magenta.
- A Raw photo takes 8 bytes per pixel on the GPU, plus its mips: about 0.65 GB for 61 MP. JPEG and PNG stay 8-bit, so their Exports don't change.
- White balance far from As Shot is slightly less exact next to clipped highlights than demosaicing again would be.
- Highlight reconstruction, lens distortion corrections and Apple's local tone map (ProfileGainTableMap) are not done. Each would be a new step on the GPU.
