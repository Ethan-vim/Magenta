# Main
Although, this app is opensource, it should standout from other opensource apps like darktable ad libreoffice.
They often have simple ui with great functionality.  This app should have have great looks and ui, and not look like vibe coded ai slop.

# Current style (prototype)

The look is industrial, like darktable and Lightroom: graphite greys, boxed Modules, nearly square corners and compact one-line sliders. It stays quiet, so the user's photo is the most colourful thing on screen, on a mid-grey Canvas that makes its brightness easy to judge. Every colour, the Inspector width and the main corner radius come from tokens in `src/renderer/styles.css`. Don't hard-code a new colour; add a token. Font sizes and spacing are still literals that follow the scales below.

## Palette

Greys only, with no accent colour, as colour in the controls changes how the photo's own colours look. The exceptions: colour is allowed as a muted functional hint on Adjustment slider tracks, and for the Histogram's channels.

| Token            | Value     | Used for                                         |
| ---------------- | --------- | ------------------------------------------------ |
| `--app-bg`       | `#1e1e1e` | Window background (also `backgroundColor` in `src/main/main.js`; keep the two in step) |
| `--canvas-bg`    | `#505050` | Canvas area behind the Document                  |
| `--well-bg`      | `#2a2a2a` | What is sunk into the Inspector: the Histogram, the Tone Curve's graph, the search box |
| `--inspector-bg` | `#303030` | Inspector panel; Toolbar; resting button background |
| `--module-bg`    | `#424242` | Module boxes and Module library rows             |
| `--module-header-bg` | `#4c4c4c` | Module headers                               |
| `--module-edge`  | `#222222` | Outline of a Module box, and the line under its header |
| `--border`       | `#565656` | Dividers, button borders; slider tracks; button hover background |
| `--text`         | `#e6e6e6` | Primary text; link buttons; focus ring; slider thumbs |
| `--text-muted`   | `#b0b0b0` | Hints, placeholders, section headings, the exported line; button hover and key-cap borders. Hints on the Canvas use `--text`, as this is too dark there |
| `--checker-light` | `= --border` | Light squares of the transparency checkerboard |
| `--checker-dark`  | `= --inspector-bg` | Dark squares of the transparency checkerboard |
| `--track-temp`    | `#4a6a94` → `#a87c3c` | Temp slider track, blue to amber |
| `--track-tint`    | `#4f8554` → `#8f5590` | Tint slider track, green to magenta |
| `--track-saturation` | `#5a5a5a` → `#a85a50` | Saturation slider track, grey to colour |
| `--histogram-red`, `-green`, `-blue` | `#8c2828`, `#288c28`, `#28288c` | Histogram channels, added together where they overlap so all three make a grey |
| `--crop-grid` | `rgb(230 230 230 / 0.5)` | The thirds, or the finer grid, inside the Crop's frame |
| `--crop-shade` | `rgb(0 0 0 / 0.35)` | Edge of those lines and the frame's handles, so they show on a white photo |

`color-scheme: dark` is set so native controls and scrollbars match.

## Type

- System UI font stack (`system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`), base size 13px.
- Section headings in the Inspector: 11px, weight 600, uppercase, `0.08em` letter spacing, `--text-muted`.
- Key caps (`<kbd>`): 12px, 1px `--text-muted` outline, `--radius` corners.

## Layout

- Two columns, full height: the Canvas takes the remaining width on the left with the Toolbar under it, and the Inspector is on the right with a 1px `--border` line on its left. The Inspector starts at `--inspector-width` (330px), and the user drags that line to resize it, from 280px up to where the Canvas is 400px wide. An invisible 8px strip over the line (`.inspector-edge`) shows the resize cursor. Double-clicking it goes back to 330px. Sliders and Module boxes take the extra width; labels and number boxes don't.
- Spacing between and around elements is in multiples of 4px (4, 8, 12, 16, 20). The exceptions are key caps (1px × 6px padding), number boxes (3px × 0) and Module headers (6px × 8px).
- The page never scrolls; panels manage their own overflow.
- Text in the chrome isn't selectable (`user-select: none`).

## Components

- **Button** (`.button-primary`): 8px × 20px padding, `--radius` (3px) corners, 1px `--border` outline on `--inspector-bg`, weight 500. On hover the background becomes `--border` and the outline `--text-muted`, with a 120ms ease. Disabled, it fades to 40% opacity with no hover effect.
- **Link button** (`.button-link`): a `<button>` that reads as a link: underlined `--text` with no background, outline or padding. For a small action that belongs to a line of text.
- **Toolbar** (`.toolbar`): one 28px-tall `--inspector-bg` row under the Canvas only, with a 1px `--border` line on top and 4px of padding at the sides. Undo and Redo are on the left, Crop and Before are together in the exact middle and the zoom level is on the right. It has to fit a 400px wide Canvas.
  - Icon button (`.toolbar-button`): 28px × 24px with no outline or background, and a 16px icon drawn in 1.5px `--text` lines. On hover its background becomes `--border`. Disabled, it fades to 40% opacity with no hover effect. It has an accessible name, and a tooltip with its shortcut in the platform's own form: `Undo (⌘Z)`. One that switches something on, such as Crop or Before, has a `--border` background and a 1px `--text` frame while it is on, with `aria-pressed`.
  - Note (`.toolbar-note`): what is happening, such as "Opening beach.webp…", right of Undo and Redo, 8px from them, in 11px `--text-muted` (`role="status"`). A long name ends in an ellipsis, with the whole text as its tooltip. It also says "That spot is too bright to judge" for the eyedropper. In Crop mode the Crop box goes above while it shows, as Straighten has that room on a wide Canvas.
  - Zoom level (`#zoom`): at the right end, an icon button 44px wide with 11px text, "Fit" or "100%", in equal-width digits. Its width never changes, so it stays under the cursor while the user scrolls on it.
- **Before label** (`.before-label`): "Before" in the Canvas's top-left corner, 8px from its edges, in `--text` on a solid `--inspector-bg` box with `--radius` corners and 4px × 8px padding, so it reads on any photo. The cursor goes through it.
- **Crop frame** (`.crop-frame`): in Crop mode, a 1px `--text` frame around the Crop with thirds inside it, 3px brackets in the corners and 16px bars on the edges, all drawn inside the frame, as it can fill the Canvas. Each edge and corner can be dragged from 8px outside to 12px inside. While the Straighten slider is dragged, a grid of 12 by 12 replaces the thirds, each line 1px `--crop-grid` with 1px `--crop-shade` beside it. The photo outside the frame is darkened in `develop.wgsl`, and beside a straightened photo is only `--canvas-bg`.
- **Crop box** (`.crop-box`): in Crop mode, in the Toolbar in two groups, each with a 1px `--border` line on both sides as tall as the Toolbar. What turns the photo is between Undo and Redo and the middle: Straighten, an Adjustment row whose slider takes the room there is (104px at least), and icon buttons for Rotate left, Rotate right, Flip across and Flip down. What frames it is between the middle and the zoom level: the shapes (radio buttons in the Histogram tabs' style), an icon button that swaps portrait and landscape, and Reset and Done as 11px text buttons. Where the Canvas is under 880px wide the groups go above the rest of the Toolbar, in one row or, if that is too narrow, one under the other, so that Crop and Before stay in place.
- **Histogram** (`.histogram`): fixed to the top of the Inspector over a 1px `--border` line, so it stays visible while the Adjustments scroll. A 128px-tall `--well-bg` band edge to edge, with square corners and no padding, empty until a photo's first count lands. Red, green and blue are drawn as steps, one per level, added together.
  - Info lines (`.histogram-info`): two lines of 11px `--text-muted` under the graph, whose height never changes. The first is the camera info. The second is the photo's size on the left and, while the cursor is over the photo, the RGB readout on the right: `--text` on a `--well-bg` box with a 1px `--border` frame. The readout is never cut and never covers another line; where there isn't room for both, the size ends in an ellipsis.
- **Export area** (`.export`): fixed to the bottom of the Inspector under a 1px `--border` line, with 16px padding, so it stays visible while the Adjustments scroll. Two buttons share its width, 8px apart and with 8px of padding at the sides so that they fit a 280px Inspector: "Export", which reads "Exporting…" while it works, and "Export edits". Once either is done, a line 8px above it says what was exported in `--text-muted` (`role="status"`), with a link button on its right. A long name is shortened with an ellipsis, never the link.
- **Module box** (`.module`): a `--module-bg` box with a 1px `--module-edge` outline and `--radius` corners, 8px from the Inspector's edges and from the next one, with 8px padding around its Adjustments. The Histogram and Export stay edge to edge, as they aren't Modules. The scrollbar lies in the 8px on the right: a 4px `--border` thumb, `--text-muted` on hover.
- **Adjustment row** (`.adjustment`): one line of 11px text with the label (64px), the slider and the number box (44px), 8px apart. The label leaves out its heading's words ("Amount" under Vignette), but the slider's accessible name keeps them. Rows are 4px apart and groups 12px apart, each group under a section heading. Built from the definitions in `src/renderer/adjustments.js`; don't write rows by hand.
  - Slider: a 4px rounded track with an upright 8px × 14px `--text` thumb, like a mixing desk's fader. The track is `--border`, or a `--track-*` gradient where the Adjustment has a colour direction to hint at.
  - Number box: right-aligned plain text with no outline or background, so only the focus ring shows it can be typed in. Values are signed (`+1.25`, `0.00`, `-1.25`, or whole numbers such as `+12`), or unsigned where they can't go below 0 (a raw's Temp, `5200 K`), in equal-width digits so they don't jitter while dragging.
  - Eyedropper (`#eyedropper`): a Toolbar icon button, 24px × 20px, at the right end of the White balance heading's line, which it doesn't make taller. Framed while it is on, when the cursor over the photo is a crosshair.
  - Disabled (no Document open): the whole fieldset fades to 40% opacity, with no hover effects.
- **Light source menu** (`.light-menu`): a native select in the button's colours, as wide as the Adjustment rows, under the White balance heading, which names it, and 8px above Temp. 11px text with the Module header's chevron 8px from the right edge. Only a raw with colours shows it.
- **Inspector tabs** (`.inspector-tabs`): MAIN and MODULES, in the Histogram tabs' style but uppercase, over a 1px `--border` line, so they stay visible while the Modules scroll.
- **Module header** (`.module-header`): a `--module-header-bg` bar with a chevron and the 13px, weight 600 name, which collapse the Module, and on the right a 10px cross that removes it, at 60% opacity until hovered or focused.
- **Module library row** (`.library li`): a box like a Module's, with the Module's name, and a 72px-wide button that reads "Add", or "Remove" halfway between `--text` and `--text-muted` (`--text` on hover) for a Module in Main. Rows are 4px apart.
- **Transparency checkerboard**: drawn only under the Document (never across the whole Canvas) in 8 CSS px squares of `--checker-light` and `--checker-dark`, starting at the Document's top-left corner. The Document and the squares are snapped to whole device pixels so edges stay crisp.
- **Empty state**: centred in the Canvas. A button and a hint, 12px apart. Shortcut hints use the platform's own form (`⌘O` on macOS, `Ctrl+O` elsewhere).

## Interaction and accessibility

- Never remove focus without a replacement. Mouse focus shows nothing; keyboard focus (`:focus-visible`) shows a 2px `--text` outline with a 2px offset, or a -2px one where something would cut it off. Text boxes are the exception: browsers count them as `:focus-visible` on a mouse click too, so they always show it.
- Landmark regions carry labels named with the glossary terms (`aria-label="Canvas"`, `aria-label="Inspector"`).

## Words

- Code, ids and APIs use the `CONTEXT.md` terms: Document, Canvas, Inspector.
- On-screen copy speaks the user's language: "Open image", "Adjustments".
- Write sentence case, with no trailing full stops on labels.
