# Main
Read README.md
When contributing, follow the rules stated in [CONTRIBUTING.md](/CONTRIBUTING.md).  Branch naming conventions apply for worktrees too
## Stack
The stack will be using:
-electron
-js
-html
-css
for a desktop app.  
Image processing runs on the GPU: WebGPU with WGSL shaders in the renderer, in 16-bit float linear light. Raw photos are unpacked by LibRaw compiled to WebAssembly (`scripts/libraw/`) and developed on the GPU. See `docs/adr/0001-gpu-pipeline-in-electron.md` and `docs/adr/0003-libraw-unpacks-gpu-develops.md`.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on `Ethan-vim/Magenta` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Details

After implementing or changing ui changes.  Check for visual bugs or visual unlogical errors.  If it's a big error, acknowledge the human and do not commit.  If it's small enough for a simple change, change it and commit normally.

`.claude/settings.json` sets `MAGENTA_BACKGROUND=1`, so the app opens without taking focus and, on a Mac, behind all other windows with no Dock icon or menu bar. When the user wants to use the app themselves, start it with `MAGENTA_BACKGROUND=0 npm start`.
