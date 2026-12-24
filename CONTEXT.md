# Magenta

An open-source desktop photo editor. This glossary names the things a user sees and works with.

## Language

**Document**:
One opened photo and everything known about it: where it came from, its original pixels, its Develop settings and its Crop. Editing never changes the original pixels. A window holds at most one Document.
_Avoid_: Image, file, project

**Canvas**:
The left region of the window where the Document is displayed.
_Avoid_: Viewport, preview, stage

**Inspector**:
The vertical panel on the right side of the window that holds controls for working on the Document. The user chooses its width, which is part of the app's layout, not of any Document.
_Avoid_: Adjustments panel, sidebar, properties panel

**Toolbar**:
The thin row of icons under the Canvas for working on the whole Document: Undo and Redo, Crop, Before and the zoom level.
_Avoid_: Status bar, bottom bar, tools panel

### Photos

**Raw photo**:
A photo as the camera's sensor recorded it, such as a CR2, NEF, ARW or ProRAW file, that no camera or app has developed. Magenta develops it itself, starting from its As Shot white balance.
_Avoid_: RAW image, raw file, negative

**Rendered photo**:
A photo that a camera or app has already developed, such as a JPEG, PNG, TIFF or WebP file. Every Document's photo is either a Raw photo or a Rendered photo.
_Avoid_: Non-raw, JPEG (for the kind), processed photo

**As Shot**:
The white balance the camera recorded when it took a Raw photo. A Raw photo's Temp and Tint start there, and resetting them goes back to it.
_Avoid_: Camera white balance, original white balance, Auto

### Editing

**Adjustment**:
One setting that changes how the Document looks, such as Exposure, Contrast or Vignette Midpoint, with a value the user chooses, starting from its default. A Raw photo has some defaults of its own, such as its As Shot white balance. Most Adjustments are one slider in the Inspector; a curve of the Tone Curve is one Adjustment whose value is its control points. Every Adjustment belongs to one Module, and within a Module may sit under a heading such as Tone or Vignette; a heading is only a label, not a thing the user works with.
_Avoid_: Filter, effect, edit, tool

**Module**:
A named, collapsible block of related Adjustments in the Inspector: Basic, Tone Curve, Color Mixer, Local contrast, Detail and Effects. Collapsed, it shows only its name. Which Modules the user has added, their order and which are collapsed is the app's layout, not part of any Document. All start collapsed. Removing a Module from Main sets its Adjustments back to their defaults.
_Avoid_: Panel, tab, section, group, plugin

**Main**:
The Inspector tab that shows the Modules the user has added, at first Basic and Tone Curve, in an order the user can change by dragging them. The order is only how they are listed: it never changes how the Document looks. Only Modules in Main move the Document away from its defaults, so a Module with changed Adjustments joins Main when its Document opens.
_Avoid_: Workspace, active modules, stack

**Module library**:
The Inspector tab, labelled Modules, that lists every Module, where the user searches for one by its name or its Adjustments' names and adds it to Main or removes it from there.
_Avoid_: Catalogue, browser, store

**Tone Curve**:
The Module that remaps the Document's brightness levels through curves drawn on a graph: the Point Curve, which moves all three colour channels alike and keeps hues, then the Red, Green and Blue Curves, each moving its own channel. A curve left as a straight line changes nothing.
_Avoid_: Curves, levels, LUT

**Control point**:
A point the user places on a curve of the Tone Curve, at an input level and the output level it maps to; the curve passes smoothly through all of them.
_Avoid_: Node, handle, anchor, knot

**Color Mixer**:
The Module that changes the Document's colours one Color range at a time: the Hue, Saturation and Luminance of each. Greys have no hue, so it never changes them.
_Avoid_: HSL, HSL panel, colour grading

**Color range**:
One of the 8 neighbouring stretches of hue that the Color Mixer changes on their own: Red, Orange, Yellow, Green, Aqua, Blue, Purple and Magenta. Neighbours blend into each other, so a colour between two belongs partly to both.
_Avoid_: Channel, colour band, swatch

**Color drag**:
Pressing on a colour in the photo and dragging up or down to change the Color ranges it belongs to, on the Color Mixer's open tab. It stays on until the user turns it off.
_Avoid_: Targeted adjustment, eyedropper, colour picker

**Develop settings**:
The complete set of Adjustments for one Document. The Document's look is always its original pixels rendered through its Develop settings, inside its Crop.
_Avoid_: Recipe, edit stack, look, preset

**Crop**:
The part of the Document that is kept, with its straightening, 90° rotation and flips. It belongs to the Document but is not an Adjustment, and it can be changed or reset at any time.
_Avoid_: Trim, cut, transform

**Step**:
One finished change to the Develop settings or the Crop, such as a whole slider drag, that Undo takes back and Redo brings back. Steps last until another Document opens or the app quits.
_Avoid_: History entry, action, snapshot

**Sidecar**:
The small file next to a photo that holds its Develop settings and Crop. It saves by itself after every change, so edits survive restarts and travel with the photo. "Export edits" writes a copy of it wherever the user chooses.
_Avoid_: Settings file, metadata file, project file

**Export**:
Writing a new image file of the Document as it currently looks, at full resolution. The original photo is never overwritten.
_Avoid_: Save, render, output

### Viewing

**Histogram**:
The graph at the top of the Inspector of how many of the Document's pixels, inside its Crop, sit at each brightness, from black on the left to white on the right, as it currently looks. Tabs choose what it graphs: all colour channels at once, luminance, or a single channel.
_Avoid_: Levels, graph, chart

**Clipping**:
Pixels of the Document that, as it currently looks, are pure black or pure white in at least one colour channel, so any detail in them is lost. The Histogram reports it, and the Canvas can mark it.
_Avoid_: Blown out, crushed, overexposed

**Before**:
The Document shown with every Adjustment at its default but with its Crop, to compare with how it currently looks.
_Avoid_: Original, preview, compare mode

**Fit**:
The zoom level at which the whole Document shows on the Canvas. At the level called 100%, one photo pixel covers exactly one pixel of the screen.
_Avoid_: Fill, full view, actual size
