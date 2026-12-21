import { MODULES, defaultDevelopSettings } from './adjustments.js';
import { SliderModule, ToneCurveModule } from './modules.js';

// shortcut: the Panel menu shows Basic and Tone Curve, or the rest; it goes when the Modules become one collapsible list (#70).
const basicPanel = ['basic', 'toneCurve'];

/**
 * Fills `fieldset` with every Module, one Panel at a time as the Panel menu picks. Calls `onChange` with the new
 * Develop settings whenever the user changes one.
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

  const change = (key, value) => {
    developSettings = { ...developSettings, [key]: value };
    onChange(developSettings);
  };
  const modules = MODULES.map((entry) => {
    const module = entry.toneCurve ? new ToneCurveModule(entry, fieldset, change) : new SliderModule(entry, change);
    panels.get(basicPanel.includes(entry.id) ? 'Basic' : 'Effects').append(module.element);
    return module;
  });
  const toneCurve = modules.find((module) => module instanceof ToneCurveModule);

  return {
    /** Shows a newly opened Document's Develop settings, and lets the user change them. */
    open(settings) {
      developSettings = settings;
      fieldset.disabled = false; // first, as the Tone Curve only lets its points be focused in an enabled fieldset
      for (const module of modules) module.show(settings);
    },

    /** Draws the Histogram's counts behind the Tone Curve, or nothing for null. */
    showCounts: (counts) => toneCurve.showCounts(counts),
  };
}

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}
