# 0001: Run Adjustments on the GPU with WebGPU, inside Electron

Date: 2026-12-14
Status: Accepted

## Context

Magenta is a non-destructive photo editor: a Document is always its original pixels rendered through its Develop settings. Every slider move re-renders the photo, so rendering must keep up with a slider at about 60 updates per second. Almost every Adjustment (exposure, contrast, white balance, colour, curves, vignette) is a per-pixel calculation.

The app is built with Electron and plain JavaScript. We considered:

- **Plain JavaScript on the CPU**: too slow for real-time previews of large photos.
- **A JavaScript "GPU framework"** (gpu.js, three.js): gpu.js is unmaintained and three.js is built for 3D scenes, so neither earns its weight over the platform API.
- **Tauri (Rust backend, system web view)**: needs a rewrite, and WebGPU support in the system web views (WebKit on macOS and Linux) is less reliable than in Electron's bundled Chromium.
- **Native C++ with Qt, like darktable**: fastest in theory, but a full rewrite in a different stack for a pipeline the GPU runs just as well from the web platform.

## Decision

- Keep Electron and JavaScript for the app, the UI and the main process.
- Render the Document on the GPU with **WebGPU**, with Adjustments written as **WGSL** shaders in the renderer.
- Process in **16-bit float, linear light, sRGB/Rec.709 primaries**: convert on load, convert back to sRGB for display and Export.
- Adjustments run in a **fixed order** that we decide, not one the user chooses.
- Live previews render at **screen resolution**. Full resolution is rendered only on Export.
- If WebGPU is not available, show a clear "graphics not supported" message. There is no CPU or WebGL2 fallback for now.
- Camera RAW decoding (later) uses **LibRaw compiled to WebAssembly**, with Rust only if that falls short.

Checked on 2026-12-14: Electron 45 (Chromium 156) exposes WebGPU on macOS (Metal) with `shader-f16`, `float32-filterable` and 16384 px textures.

## Consequences

- Contributors working on the pipeline need WGSL as well as JavaScript.
- Linux support depends on the GPU driver exposing WebGPU in Chromium. Linux is best-effort until users need it, at which point a WebGL2 fallback is the likely answer.
- A user-reorderable stack of edits (layers) would need a different pipeline design. That is out of scope for a Lightroom-style editor.
