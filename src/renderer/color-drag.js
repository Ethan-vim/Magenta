// Color drag: pressing on a colour in the photo and dragging up or down moves the Color Mixer's sliders for it.
import { hueOf, mixerDrag } from './color-mixer.js';

/** How far the bar is from the cursor and from the Canvas's edges, in CSS px. */
const BAR_GAP = 24;
const EDGE_GAP = 8;

/**
 * Runs the drags, and `bar`, which shows the value of the pressed colour's main Color range beside the cursor meanwhile.
 * @param {(changes: Record<string, number>) => void} onChange called with new Develop settings as the user drags
 * @param {() => void} onGrey called when what the user pressed on has no colour to change
 */
export function createColorDrag(bar, onChange, onGrey) {
  const [level, label] = bar.children;
  /** The drag under way: how far up it is in CSS px and, once the photo's pixel has been read, what it changes. Or null. */
  let drag = null;

  /** Applies how far the drag is, and shows it. */
  function follow() {
    const { target, distance } = drag;
    const changes = target.changes(distance);
    if (distance !== null) onChange(changes);
    const value = changes[target.key];
    level.style.height = `${(value + 100) / 2}%`;
    label.textContent = `${target.name} ${value > 0 ? '+' : ''}${value}`;
    return value;
  }

  /** Puts the bar beside `place` with its level at that height, or as near as the Canvas's edges allow. */
  function placeBar({ x, y }, value) {
    bar.hidden = false;
    const canvas = bar.parentElement;
    const { offsetWidth: width, offsetHeight: height } = bar;
    const top = y - (height * (100 - value)) / 200;
    const fits = x + BAR_GAP + width + EDGE_GAP + label.offsetWidth + EDGE_GAP <= canvas.clientWidth;
    bar.classList.toggle('before-cursor', !fits);
    bar.style.left = `${fits ? x + BAR_GAP : x - BAR_GAP - width}px`;
    bar.style.top = `${Math.max(EDGE_GAP, Math.min(top, canvas.clientHeight - height - EDGE_GAP))}px`;
  }

  return {
    /**
     * The user pressed at `place` ({ x, y } on the Canvas, in CSS px), on the colour that `reading` resolves to, as
     * linear [red, green, blue]. The drag changes `property`, one of COLOR_PROPERTIES, from what it is in `developSettings`.
     */
    async press(place, reading, property, developSettings) {
      const own = (drag = { distance: null, held: true });
      const hue = hueOf(await reading);
      if (drag !== own) return; // over, or another has started
      if (hue === null) {
        drag = null;
        onGrey();
        return;
      }
      drag.target = mixerDrag(hue, property, developSettings);
      const value = follow();
      if (drag.held) placeBar(place, value);
      else drag = null;
    },

    /** The mouse is `distance` CSS px above where it was pressed. */
    move(distance) {
      if (!drag?.held) return; // none, or the last one, still being read
      drag.distance = distance;
      if (drag.target) follow();
    },

    /** The mouse was released. A drag quicker than the reading of its pixel still counts. */
    release() {
      if (drag) drag.held = false;
      if (drag?.target) drag = null;
      bar.hidden = true;
    },

    /** Ends the drag under way, if any, where it is. */
    cancel() {
      drag = null;
      bar.hidden = true;
    },
  };
}
