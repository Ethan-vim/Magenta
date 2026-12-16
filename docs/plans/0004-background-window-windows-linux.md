# Plan 0004: Keep the background window behind on Windows and Linux

For a later ticket. Nothing here is built yet, and the approaches below are untested candidates.

## Today

`.claude/settings.json` sets `OPENLR_BACKGROUND=1`, so this applies only when Claude launches the app or its tests.

| | Mac | Windows and Linux |
|---|---|---|
| Opens without taking focus | Yes, measured | Uses `showInactive()`, not tested there |
| Opens behind all other windows | Yes, measured | No |
| Comes forward when used, goes back when not | Yes, with faked app events in the e2e test | No |
| Quits when its window is closed | Yes | Yes, as any normal launch does |

The Mac version is `staysBehind` and `putBehind` in `src/main/main.js`. It puts the window one level below normal windows with `setAlwaysOnTop(true, 'normal', -1)`.

## Goals

On Windows and Linux (X11), when `OPENLR_BACKGROUND=1`:

- The window opens behind all other windows and doesn't take focus.
- Windows opened later cover it, and it never comes forward by itself, including when it is resized or maximised.
- Clicking it brings it to the front. Clicking another app's window lets that window cover it again.

Launches without `OPENLR_BACKGROUND=1` don't change.

## Out of scope

Hiding the window completely, the Mac behaviour, and forcing the order on Wayland, where apps can't control how their windows are stacked. On Wayland the app keeps today's behaviour.

## Constraints

- **Don't reuse the Mac call.** The level is Mac-only. Elsewhere, `setAlwaysOnTop(true, …)` would keep the window on top of everything.
- **`blur()` didn't work on a Mac.** The window still ended up in front after `showInactive()` then `blur()`. Measure it before relying on it elsewhere.
- **The Mac app events don't exist there.** `did-become-active` and `did-resign-active` are Mac-only. Use the window's `focus` and `blur` events, and check that opening a file dialog doesn't send the window back.

## Approaches to try, in order

1. Open with `showInactive()`, then `blur()`, and measure the window order.
2. Open with `win.minimize()` instead of showing the window. This is simple, but check that the screenshot tests still pass, since a minimised window may not draw.
3. Ask the system directly: `SetWindowPos` with `HWND_BOTTOM` on Windows, `_NET_WM_STATE_BELOW` on X11. Electron has no API for either, so this needs native code or a helper tool. Only do it if 1 and 2 fail and the problem is worth a dependency.

If nothing simple works on a platform, keep today's behaviour there and record why in this plan.

## Build order

1. On a real Windows machine and a real X11 desktop, confirm that today's launch doesn't take focus.
2. Try the approaches in a throwaway app. Measure the real window order, not only what Electron reports: `EnumWindows` on Windows, `xprop -root _NET_CLIENT_LIST_STACKING` on X11.
3. Add the one that works to `src/main/main.js`, next to the Mac version.
4. Extend the test "in the background the window opens without focus…" in `tests/e2e/smoke.spec.js`. Its window-order checks run only on a Mac today.
5. Update the `OPENLR_BACKGROUND` note in `.claude/CLAUDE.md`.

## Done when

- Each goal is measured on Windows and on X11, or the platform is recorded here as not possible.
- `npm test` and `npm run test:e2e` pass on a Mac, Windows and X11.
- Undoing the change makes the extended test fail on that platform.
