import { ADJUSTMENTS, clamp, defaultDevelopSettings, format, parse } from './adjustments.js';

/**
 * Fills `fieldset` with a slider and a number box for every Adjustment.
 * Calls `onChange` with the new Develop settings whenever the user changes one.
 */
export function createInspector(fieldset, onChange) {
  let developSettings = defaultDevelopSettings();

  const groups = new Map();
  const showRows = ADJUSTMENTS.map((adjustment) => {
    const { key, label, group, min, max, step } = adjustment;
    if (!groups.has(group)) {
      const section = element('section', { className: 'adjustment-group' });
      section.append(element('h3', { className: 'inspector-title', textContent: group }));
      fieldset.append(section);
      groups.set(group, section);
    }

    const id = `adjustment-${key}`;
    const slider = element('input', { type: 'range', id, min, max, step });
    const box = element('input', { type: 'text', inputMode: 'decimal', ariaLabel: `${label} value` });
    const row = element('div', { className: 'adjustment' });
    row.append(element('label', { htmlFor: id, textContent: label }), box, slider);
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
    show();
    return show;
  });

  return {
    /** Shows a newly opened Document's Develop settings, and lets the user change them. */
    open(settings) {
      developSettings = settings;
      for (const show of showRows) show();
      fieldset.disabled = false;
    },
  };
}

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}
