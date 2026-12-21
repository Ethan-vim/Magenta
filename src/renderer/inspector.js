import { MODULES, defaultDevelopSettings } from './adjustments.js';
import { selectableTabs } from './histogram.js';
import { SliderModule, ToneCurveModule, addToMain, readLayout, removeFromMain } from './modules.js';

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
 * library lists all of them. Calls `onChange` with the new Develop settings whenever the user changes one.
 */
export function createInspector(container, onChange) {
  const tabs = [...container.querySelectorAll('.inspector-tabs [role="tab"]')];
  const [, modulesTab] = tabs;
  const mainList = container.querySelector('.adjustments');
  const emptyMain = container.querySelector('.main-empty');
  const search = container.querySelector('#module-search');
  const library = container.querySelector('.library');
  const noMatch = container.querySelector('#no-match');

  let developSettings = defaultDevelopSettings();
  const savedLayout = readLayout(localStorage.getItem(LAYOUT_KEY));
  /** The ids of the Modules in Main. */
  let main = savedLayout.main;

  const change = (key, value) => {
    developSettings = { ...developSettings, [key]: value };
    onChange(developSettings);
  };
  const entries = MODULES.map((entry) => {
    const { id, title } = entry;
    const module = entry.toneCurve ? new ToneCurveModule(entry, change) : new SliderModule(entry, change);
    module.expanded = !savedLayout.collapsed.includes(id);
    module.element.addEventListener('toggle', saveLayout);
    module.removeButton.addEventListener('click', () => remove(id, title, module));
    mainList.append(module.element);

    const row = document.createElement('li');
    const rowButton = document.createElement('button');
    rowButton.type = 'button';
    rowButton.className = 'button-primary';
    rowButton.addEventListener('click', () => {
      if (main.includes(id)) {
        remove(id, title, module);
        return;
      }
      main = addToMain(main, id);
      showMain();
      saveLayout();
    });
    row.append(title, rowButton);
    library.append(row);
    return { id, title, module, row, rowButton };
  });
  const modules = entries.map(({ module }) => module);
  const toneCurve = modules.find((module) => module instanceof ToneCurveModule);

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
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ main, collapsed }));
  }

  /** Whether the user is being asked about removing a Module, so a double-click doesn't ask twice. */
  let asking = false;
  async function remove(id, title, module) {
    if (asking) return;
    if (!module.isDefault(developSettings)) {
      const defaults = module.defaults();
      asking = true;
      const agreed = await window.magenta.confirmRemoveModule(title, Object.keys(defaults).length);
      asking = false;
      if (!agreed) return;
      developSettings = { ...developSettings, ...defaults };
      module.show(developSettings);
      onChange(developSettings);
    }
    main = removeFromMain(main, id);
    showMain();
    saveLayout();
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
