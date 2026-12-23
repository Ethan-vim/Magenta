import { MODULES, defaultDevelopSettings } from './adjustments.js';
import { selectableTabs } from './histogram.js';
import { SliderModule, ToneCurveModule, addToMain, layoutText, readLayout, removeFromMain } from './modules.js';

/** Where `localStorage` keeps the Module layout, which is the app's and not a Document's. */
const LAYOUT_KEY = 'moduleLayout';
/** Where `localStorage` keeps the Inspector's width in CSS px, once the user has changed it. */
const WIDTH_KEY = 'inspectorWidth';

/** Lets the user drag the left edge of `container`, the Inspector, to resize it. styles.css sets the limits. */
function makeResizable(container) {
  const edge = container.querySelector('.inspector-edge');
  const setWidth = (width) => container.style.setProperty('--inspector-width', `${width}px`);
  const saved = parseInt(localStorage.getItem(WIDTH_KEY), 10);
  if (saved) setWidth(saved);

  /** Where the pointer would be if the Inspector had no width. */
  let origin;
  edge.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    edge.setPointerCapture(event.pointerId);
    origin = event.clientX + container.offsetWidth;
  });
  edge.addEventListener('pointermove', (event) => {
    if (!edge.hasPointerCapture(event.pointerId)) return;
    setWidth(origin - event.clientX);
    const width = container.offsetWidth; // within the limits, however far the pointer is
    setWidth(width);
    localStorage.setItem(WIDTH_KEY, width);
  });
  edge.addEventListener('dblclick', () => {
    container.style.removeProperty('--inspector-width');
    localStorage.removeItem(WIDTH_KEY);
  });
}

/**
 * Runs the Main and Modules tabs in `container`, the Inspector: Main shows the Modules the user has added, and the Module
 * library lists all of them. Calls `onChange` with the new Develop settings whenever the user changes one, and when they remove a
 * Module, which resets its Adjustments, with its id too. Calls `onLayout` when a Module is added, removed, collapsed or expanded.
 */
export function createInspector(container, onChange, onLayout) {
  const tabs = [...container.querySelectorAll('.inspector-tabs [role="tab"]')];
  const [, modulesTab] = tabs;
  const mainList = container.querySelector('.adjustments');
  const emptyMain = container.querySelector('.main-empty');
  const search = container.querySelector('#module-search');
  const library = container.querySelector('.library');
  const noMatch = container.querySelector('#no-match');

  let developSettings = defaultDevelopSettings();
  /** The open Document's photo, whose defaults the Modules reset to, or null. */
  let photo = null;
  const savedLayout = readLayout(localStorage.getItem(LAYOUT_KEY));
  /** The ids of the Modules in Main. */
  let main = savedLayout.main;

  const change = (changes) => {
    developSettings = { ...developSettings, ...changes };
    onChange(developSettings);
  };
  const entries = MODULES.map((entry) => {
    const { id, title } = entry;
    const module = new (entry.toneCurve ? ToneCurveModule : SliderModule)(entry, change, () => photo);
    module.expanded = !savedLayout.collapsed.includes(id);
    module.element.addEventListener('toggle', saveLayout);
    // Neither button takes a double-click's second click: another Module's cross, or Add, is under the cursor by then.
    module.removeButton.addEventListener('click', (event) => {
      if (event.detail < 2) remove(id, module);
    });
    mainList.append(module.element);

    const row = document.createElement('li');
    const rowButton = document.createElement('button');
    rowButton.type = 'button';
    rowButton.className = 'button-primary';
    rowButton.addEventListener('click', (event) => {
      if (event.detail > 1) return;
      if (main.includes(id)) remove(id, module);
      else setInMain(id, true);
    });
    row.append(title, rowButton);
    library.append(row);
    return { id, title, module, row, rowButton };
  });
  const modules = entries.map(({ module }) => module);
  const toneCurve = modules.find((module) => module instanceof ToneCurveModule);
  const colorMixer = entries.find(({ id }) => id === 'colorMixer').module;

  /** Shows which Modules are in Main, on both tabs. */
  function showMain() {
    for (const { id, title, module, rowButton } of entries) {
      const added = main.includes(id);
      module.element.hidden = !added;
      rowButton.classList.toggle('remove', added);
      rowButton.textContent = added ? 'Remove' : 'Add';
      rowButton.ariaLabel = `${rowButton.textContent} ${title}`;
    }
    emptyMain.hidden = main.length > 0;
  }

  function saveLayout() {
    const collapsed = entries.filter(({ module }) => !module.expanded).map(({ id }) => id);
    localStorage.setItem(LAYOUT_KEY, layoutText(main, collapsed));
    onLayout();
  }

  /** Adds the Module `id` to Main, or takes it out without resetting its Adjustments. */
  function setInMain(id, added) {
    main = added ? addToMain(main, id) : removeFromMain(main, id);
    showMain();
    saveLayout();
  }

  function remove(id, module) {
    developSettings = { ...developSettings, ...module.defaults() };
    module.show(developSettings);
    setInMain(id, false);
    onChange(developSettings, id);
  }

  selectableTabs(tabs, (selected) => {
    for (const tab of tabs) container.querySelector(`#${tab.getAttribute('aria-controls')}`).hidden = tab !== selected;
  });
  container.querySelector('#add-modules').addEventListener('click', () => {
    modulesTab.focus(); // as this button is about to be hidden
    modulesTab.click();
  });
  search.addEventListener('input', () => {
    for (const { module, row } of entries) row.hidden = !module.matches(search.value);
    noMatch.textContent = entries.every(({ row }) => row.hidden) ? 'No Modules match' : '';
  });
  showMain();
  makeResizable(container);

  return {
    /**
     * Shows the Develop settings of a newly opened Document, or after Undo or Redo, and lets the user change them. Puts the
     * Modules they change from the defaults of `documentPhoto`, the Document's photo, in Main.
     */
    open(settings, documentPhoto) {
      developSettings = settings;
      photo = documentPhoto;
      for (const { id, module } of entries) {
        module.body.disabled = false; // first, as the Tone Curve only lets its points be focused in an enabled fieldset
        module.show(settings);
        if (!module.isDefault(settings)) setInMain(id, true);
      }
    },

    setInMain,

    /** The property that the Color Mixer's open tab changes, or null while the Module is collapsed or not in Main. */
    mixerTab: () => (main.includes('colorMixer') && colorMixer.expanded ? colorMixer.openTab : null),

    /** Changes the Color Mixer's Adjustments in `changes`, by key, as if the user had moved their sliders. */
    changeMixer(changes) {
      change(changes);
      colorMixer.show(developSettings);
    },

    /** Draws the Histogram's counts behind the Tone Curve, or nothing for null. */
    showCounts: (counts) => toneCurve.showCounts(counts),
  };
}
