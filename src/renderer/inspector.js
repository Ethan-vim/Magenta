import { ADJUSTMENTS, clamp, defaultDevelopSettings, format, parse } from './adjustments.js';
import { createToneCurve } from './tone-curve.js';

/**
 * Fills `fieldset` with a slider and a number box for every Adjustment, one Panel at a time as the Panel menu picks,
 * and the Tone Curve at the bottom of Basic. Calls `onChange` with the new Develop settings whenever the user changes one.
 */
export function createInspector(fieldset, onChange) {
  let developSettings = defaultDevelopSettings();

  // Not saved, so a restart is back on Basic.
  const menu = fieldset.closest('.inspector').querySelector('.panel-menu');
  const panels = new Map(
    [...menu.options].map(({ value }) => {
      const panel = element('div', { hidden: value !== menu.value });
      fieldset.append(panel);
      return [value, panel];
    }),
  );
  menu.addEventListener('change', () => {
    for (const [value, panel] of panels) panel.hidden = value !== menu.value;
  });

  const groups = new Map();
  const showRows = ADJUSTMENTS.map((adjustment) => {
    const { key, label, panel, group, min, max, step } = adjustment;
    if (!groups.has(group)) {
      const section = element('section', { className: 'adjustment-group' });
      section.append(element('h3', { className: 'inspector-title', textContent: group }));
      panels.get(panel).append(section);
      groups.set(group, section);
    }

    const id = `adjustment-${key}`;
    const slider = element('input', { type: 'range', id, min, max, step });
    const box = element('input', { type: 'text', inputMode: 'decimal', ariaLabel: `${label} value` });
    const name = element('label', { htmlFor: id, textContent: label });
    const row = element('div', { className: 'adjustment' });
    row.append(name, box, slider);
    groups.get(group).append(row);

    const show = () => {
      const value = developSettings[key];
      slider.value = value;
      box.value = slider.ariaValueText = format(adjustment, value);
    };
    const change = (value) => {
      developSettings = { ...developSettings, [key]: value };
      show();
      onChange(developSettings);
    };
    slider.addEventListener('input', () => change(slider.valueAsNumber));
    // Fires on Enter, and on leaving the box if its text was edited.
    box.addEventListener('change', () => {
      const value = parse(adjustment, box.value);
      if (value === null) show();
      else change(clamp(adjustment, value));
    });
    box.addEventListener('keydown', (event) => {
      const direction = { ArrowUp: 1, ArrowDown: -1 }[event.key];
      if (!direction) return;
      event.preventDefault(); // or the cursor jumps to the start or end of the text
      const value = parse(adjustment, box.value) ?? developSettings[key];
      change(clamp(adjustment, value + direction * step * (event.shiftKey ? 10 : 1)));
    });
    for (const target of [name, slider]) {
      target.addEventListener('dblclick', () => {
        // Disabling the fieldset doesn't stop clicks on a label.
        if (!fieldset.disabled) change(adjustment.default);
      });
    }
    show();
    return show;
  });

  const toneCurve = createToneCurve(panels.get('Basic'), fieldset, (pointCurve) => {
    developSettings = { ...developSettings, pointCurve };
    onChange(developSettings);
  });

  return {
    /** Shows a newly opened Document's Develop settings, and lets the user change them. */
    open(settings) {
      developSettings = settings;
      for (const show of showRows) show();
      fieldset.disabled = false;
      toneCurve.show(settings.pointCurve);
    },

    /** Draws the Histogram's luminance `counts` behind the Tone Curve, or nothing for null. */
    showCounts: toneCurve.showCounts,
  };
}

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}
