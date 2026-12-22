// The Inspector's building blocks: a Slider per Adjustment, and a Module per entry of MODULES. Both kinds of Module,
// SliderModule and ToneCurveModule, have show(settings), defaults(), isDefault(settings), matches(query), expanded, body,
// removeButton and element.
import { ADJUSTMENTS, MODULES, adjustmentsFor, clamp, defaultDevelopSettings, format, fromSlider, parse, toSlider } from './adjustments.js';
import { CURVES, createToneCurve } from './tone-curve.js';

const adjustmentByKey = new Map(ADJUSTMENTS.map((adjustment) => [adjustment.key, adjustment]));

/** A Module's Adjustments, as { key, label }: its sliders', or the Tone Curve's curves. */
function adjustmentsOf(module) {
  if (module.toneCurve) return CURVES.map(({ key, name }) => ({ key, label: name }));
  return module.headings.flatMap(({ keys }) => keys.map((key) => adjustmentByKey.get(key)));
}

/** The default values of a Module's Adjustments for `photo` (see defaultDevelopSettings()), by key. */
export function moduleDefaults(module, photo) {
  const defaults = defaultDevelopSettings(photo);
  return Object.fromEntries(adjustmentsOf(module).map(({ key }) => [key, defaults[key]]));
}

/** Whether every one of a Module's Adjustments is at `photo`'s default in `settings`. */
export function isModuleDefault(module, settings, photo) {
  // A curve's value is its points, so compare by content.
  return Object.entries(moduleDefaults(module, photo)).every(([key, value]) => JSON.stringify(settings[key]) === JSON.stringify(value));
}

/** Whether `query` is in a Module's name or any of its Adjustments' labels, ignoring case. */
export function moduleMatches(module, query) {
  const text = query.trim().toLowerCase();
  return [module.title, ...adjustmentsOf(module).map(({ label }) => label)].some((label) => label.toLowerCase().includes(text));
}

/** `main`, the ids of the Modules in Main, with the Module `id` added in its fixed place. */
export function addToMain(main, id) {
  return MODULES.map((module) => module.id).filter((each) => each === id || main.includes(each));
}

/** `main` without the Module `id`. */
export function removeFromMain(main, id) {
  return main.filter((each) => each !== id);
}

/**
 * The Module layout in `text`, its saved JSON or null: the ids of the Modules in Main and of the collapsed ones. What can't
 * be read is at its default, every Module in Main and expanded, and ids of no Module are left out.
 */
export function readLayout(text) {
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    // Left undefined, so both lists below are at their defaults.
  }
  const ids = MODULES.map(({ id }) => id);
  const read = (list, byDefault) => (Array.isArray(list) ? ids.filter((id) => list.includes(id)) : byDefault);
  return { main: read(saved?.main, ids), collapsed: read(saved?.collapsed, []) };
}

/**
 * One Adjustment's label, slider and number box, under `heading` if there is one. Calls `onChange` with the new value
 * whenever the user changes it. A double-click resets it to `defaultValue()`, by default the Adjustment's own.
 */
export class Slider {
  #adjustment;
  #range;
  #box;
  #value;

  constructor(adjustment, heading, onChange, defaultValue = () => adjustment.default) {
    const { key, label } = adjustment;
    const id = `adjustment-${key}`;
    const range = (this.#range = element('input', { type: 'range', id, ariaLabel: label }));
    const box = (this.#box = element('input', { type: 'text', inputMode: 'decimal', ariaLabel: `${label} value` }));
    // Without the heading's words, which are just above it: "Amount" under Vignette.
    const name = element('label', { htmlFor: id, textContent: label.replace(`${heading} `, '') });
    this.element = element('div', { className: 'adjustment' });
    this.element.append(name, range, box);

    const change = (value) => {
      this.show(value);
      onChange(value);
    };
    const step = (event, direction, from) => {
      if (!direction) return;
      event.preventDefault(); // or the cursor jumps to the start or end of the text, or the slider moves by itself
      change(clamp(this.#adjustment, from + direction * this.#adjustment.step * (event.shiftKey ? 10 : 1)));
    };
    range.addEventListener('input', () => change(fromSlider(this.#adjustment, range.valueAsNumber)));
    range.addEventListener('keydown', (event) => {
      step(event, { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key], this.#value);
    });
    // Fires on Enter, and on leaving the box if its text was edited.
    box.addEventListener('change', () => {
      const value = parse(this.#adjustment, box.value);
      if (value === null) this.show(this.#value);
      else change(clamp(this.#adjustment, value));
    });
    box.addEventListener('keydown', (event) => {
      step(event, { ArrowUp: 1, ArrowDown: -1 }[event.key], parse(this.#adjustment, box.value) ?? this.#value);
    });
    for (const target of [name, range]) {
      target.addEventListener('dblclick', () => {
        // A disabled fieldset doesn't stop clicks on a label, but it does make the slider :disabled.
        if (!range.matches(':disabled')) change(defaultValue());
      });
    }
    this.show(adjustment.default, adjustment);
  }

  /** Shows `value`, as `adjustment` has it if the photo now needs another range or spacing. */
  show(value, adjustment = this.#adjustment) {
    this.#adjustment = adjustment;
    this.#value = value;
    const [min, max, place] = [adjustment.min, adjustment.max, value].map((each) => toSlider(adjustment, each));
    // `any`, as whole Kelvin aren't evenly spaced. The value comes last, as the others limit it.
    Object.assign(this.#range, { min, max, step: adjustment.mireds ? 'any' : adjustment.step, value: place });
    this.#box.value = this.#range.ariaValueText = format(this.#adjustment, value);
  }
}

/**
 * What both kinds of Module share: a header button, with a chevron and the Module's name, that collapses it to the header
 * and expands it again, beside it `removeButton`, which does nothing by itself, and below them `body`, the fieldset its
 * Adjustments go in. Starts expanded and disabled. `element` gets a `toggle` event when it collapses or expands. Its defaults
 * are those of `photo()`, the open Document's photo or null.
 */
class Module {
  #module;
  #header;

  constructor(module, photo) {
    this.#module = module;
    this.photo = photo;
    this.#header = element('button', { type: 'button', ariaExpanded: 'true' });
    this.#header.append(element('span', { className: 'module-chevron', ariaHidden: 'true' }), module.title);
    this.#header.addEventListener('click', () => (this.expanded = !this.expanded));
    const title = element('h2', { className: 'module-title' });
    title.append(this.#header);
    this.removeButton = element('button', { type: 'button', className: 'module-remove', ariaLabel: `Remove ${module.title}`, title: 'Remove' });
    const header = element('div', { className: 'module-header' });
    header.append(title, this.removeButton);
    // Its own fieldset, as a disabled one would disable the header too.
    this.body = element('fieldset', { className: 'module-body', disabled: true });
    this.element = element('section', { className: 'module' });
    this.element.append(header, this.body);
  }

  get expanded() {
    return !this.body.hidden;
  }

  set expanded(expanded) {
    this.body.hidden = !expanded;
    this.#header.ariaExpanded = String(expanded);
    this.element.dispatchEvent(new Event('toggle'));
  }

  defaults() {
    return moduleDefaults(this.#module, this.photo());
  }

  isDefault(settings) {
    return isModuleDefault(this.#module, settings, this.photo());
  }

  matches(query) {
    return moduleMatches(this.#module, query);
  }
}

/** A Module of Sliders under its headings. Calls `onChange` with an Adjustment's key and new value whenever the user changes one. */
export class SliderModule extends Module {
  #sliders = new Map();

  constructor(module, onChange, photo) {
    super(module, photo);
    for (const { title, keys, eyedropper } of module.headings) {
      const group = element('section', { className: 'adjustment-group' });
      if (title) group.append(element('h3', { className: 'inspector-title', textContent: title }));
      if (eyedropper) group.append(eyedropperButton());
      for (const key of keys) {
        const slider = new Slider(adjustmentByKey.get(key), title, (value) => onChange(key, value), () => this.defaults()[key]);
        group.append(slider.element);
        this.#sliders.set(key, slider);
      }
      this.body.append(group);
    }
  }

  show(settings) {
    for (const adjustment of adjustmentsFor(this.photo())) this.#sliders.get(adjustment.key)?.show(settings[adjustment.key], adjustment);
  }
}

/** The Tone Curve Module. Calls `onChange` with a curve's key and new points whenever the user changes them. */
export class ToneCurveModule extends Module {
  #toneCurve;

  constructor(module, onChange, photo) {
    super(module, photo);
    this.#toneCurve = createToneCurve(this.body, this.body, onChange);
  }

  /** Shows the curves in `settings`, and lets the user change them if the Module is now enabled. */
  show(settings) {
    this.#toneCurve.show(settings);
  }

  /** Draws the Histogram's counts behind the curve, or nothing for null. */
  showCounts(counts) {
    this.#toneCurve.showCounts(counts);
  }
}

/** The white balance eyedropper's button, which renderer.js runs. */
function eyedropperButton() {
  const name = 'Pick a neutral colour';
  const button = element('button', { type: 'button', id: 'eyedropper', className: 'toolbar-button', ariaLabel: name, ariaPressed: 'false', title: `${name} (W)` });
  button.innerHTML = '<svg width="16" height="16" aria-hidden="true"><path d="M9 4.5l-6 6V13h2.5l6-6M7.5 3L13 8.5M9.25 4.75L11.5 2.5a1.414 1.414 0 0 1 2 2L11.25 6.75" /></svg>';
  return button;
}

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}
