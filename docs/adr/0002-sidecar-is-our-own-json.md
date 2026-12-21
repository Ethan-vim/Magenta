# 0002: Keep edits in our own JSON Sidecar, not in Adobe's XMP

Date: 2026-12-21
Status: Accepted

## Context

Edits must survive closing the app and travel with the photo, without changing the photo. Lightroom and Camera Raw keep theirs in an `.xmp` file next to it, a format other apps can read. We considered:

- **XMP with Adobe's `crs:` settings.** Lightroom uses the same file name, so each app could overwrite the other's edits. The numbers would also mislead: Magenta's Adjustments have similar names but their own maths, so the same value looks different in Lightroom.
- **A database inside the app.** Edits would be lost when a photo moves to another folder or computer.
- **Our own file.**

## Decision

- The Sidecar is a JSON text file next to the photo, named after the whole file name: `beach.jpg.magenta`. The photo's own extension stays in, so `beach.jpg` and `beach.png` don't share one.
- It has a format version. Values are checked when read, as the file can come from anyone.

## Consequences

- Edits don't carry over to or from Lightroom. Importing XMP could be added later without changing this.
- Renaming or moving a photo outside Magenta leaves its Sidecar behind unless the user moves both.
- Once people have saved files, a change to the format needs a new version and code that still reads the old one.
