# Magenta

An open-source desktop photo editor. This glossary names the things a user sees and works with.

## Language

**Document**:
One opened photo and everything known about it: where it came from, its original pixels, and its Develop settings. Editing never changes the original pixels. A window holds at most one Document.
_Avoid_: Image, file, project

**Canvas**:
The left region of the window where the Document is displayed.
_Avoid_: Viewport, preview, stage

**Inspector**:
The vertical panel on the right side of the window that holds controls for working on the Document.
_Avoid_: Adjustments panel, sidebar, properties panel

### Editing

**Adjustment**:
One setting that changes how the Document looks, such as Exposure, Contrast or Vignette Midpoint, with a value the user chooses. Each slider in the Inspector is one Adjustment. Every Adjustment belongs to one Panel, and within a Panel sits under a heading such as Tone or Vignette; a heading is only a label, not a thing the user works with.
_Avoid_: Filter, effect, edit, tool

**Panel**:
A named set of Adjustments that the Inspector shows one at a time, such as Basic or Effects. The user picks which Panel to see; picking one changes nothing about the Document.
_Avoid_: Tab, section, group

**Develop settings**:
The complete set of Adjustments for one Document. The Document's look is always its original pixels rendered through its Develop settings.
_Avoid_: Recipe, edit stack, look, preset

**Sidecar**:
The small file saved next to a photo that holds its Develop settings, so edits survive restarts and travel with the photo.
_Avoid_: Settings file, metadata file, project file

**Export**:
Writing a new image file of the Document as it currently looks, at full resolution. The original photo is never overwritten.
_Avoid_: Save, render, output

### Viewing

**Histogram**:
The graph at the top of the Inspector of how many of the Document's pixels sit at each brightness, from black on the left to white on the right, as it currently looks. Tabs choose what it graphs: all colour channels at once, luminance, or a single channel.
_Avoid_: Levels, graph, chart

**Clipping**:
Pixels of the Document that, as it currently looks, are pure black or pure white in at least one colour channel, so any detail in them is lost. The Histogram reports it, and the Canvas can mark it.
_Avoid_: Blown out, crushed, overexposed
