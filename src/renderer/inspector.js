import { MODULES, defaultDevelopSettings } from './adjustments.js';
import { SliderModule, ToneCurveModule } from './modules.js';

/** Fills `container` with every Module, in order. Calls `onChange` with the new Develop settings whenever the user changes one. */
export function createInspector(container, onChange) {
  let developSettings = defaultDevelopSettings();

  const change = (key, value) => {
    developSettings = { ...developSettings, [key]: value };
    onChange(developSettings);
  };
  const modules = MODULES.map((entry) => {
    const module = entry.toneCurve ? new ToneCurveModule(entry, change) : new SliderModule(entry, change);
    container.append(module.element);
    return module;
  });
  const toneCurve = modules.find((module) => module instanceof ToneCurveModule);

  return {
    /** Shows a newly opened Document's Develop settings, and lets the user change them. */
    open(settings) {
      developSettings = settings;
      for (const module of modules) {
        module.body.disabled = false; // first, as the Tone Curve only lets its points be focused in an enabled fieldset
        module.show(settings);
      }
    },

    /** Draws the Histogram's counts behind the Tone Curve, or nothing for null. */
    showCounts: (counts) => toneCurve.showCounts(counts),
  };
}
