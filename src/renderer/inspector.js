import { MODULES, defaultDevelopSettings } from './adjustments.js';
import { selectableTabs } from './histogram.js';
import { SliderModule, ToneCurveModule, readLayout } from './modules.js';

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
  // Or a Module's header that the Inspector's new width brings to where the press was would start to be dragged.
  edge.addEventListener('mousedown', (event) => event.preventDefault());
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
 * Lets the user reorder the Modules in `list`, Main, by dragging their headers, or with Alt and the up and down arrow keys on
 * one. Calls `onMove` after each move.
 */
function makeReorderable(list, onMove) {
  const panel = list.closest('.inspector-scroll');
  const line = document.createElement('div');
  line.className = 'drop-line';
  /** The Module being dragged, or null. */
  let dragged = null;
  /** The Module it would land under, null for the top, or undefined for where it already is. */
  let above;

  const shown = () => [...list.querySelectorAll('.module:not([hidden])')];
  /** Moves `module` right under the Module `other`, or to the top for null. */
  const move = (module, other) => {
    list.moveBefore(module, other ? other.nextSibling : list.firstChild); // unlike before(), it keeps the focus
    onMove();
  };
  const showDrop = (target) => {
    above = target;
    line.remove();
    if (above === undefined) return;
    line.style.top = `${above ? above.offsetTop + above.offsetHeight + 3 : shown()[0].offsetTop - 5}px`; // in the 8px gap
    panel.append(line);
  };

  list.addEventListener('dragstart', (event) => {
    const header = event.target.closest?.('.module-header');
    if (!header) return; // selected text
    dragged = header.parentElement;
    event.dataTransfer.effectAllowed = 'move';
    dragged.classList.add('dragged');
  });
  panel.addEventListener('dragover', (event) => {
    if (!dragged) return;
    event.preventDefault(); // or it can't be dropped here
    const modules = shown();
    const target = modules.findLast((module) => {
      const { top, height } = module.getBoundingClientRect();
      return event.clientY > top + height / 2;
    }) ?? null;
    const stays = target === dragged || target === (modules[modules.indexOf(dragged) - 1] ?? null);
    showDrop(stays ? undefined : target);
  });
  panel.addEventListener('dragleave', (event) => {
    if (!panel.contains(event.relatedTarget)) showDrop(undefined);
  });
  panel.addEventListener('drop', (event) => {
    if (!dragged) return;
    event.preventDefault();
    if (above !== undefined) move(dragged, above);
  });
  list.addEventListener('dragend', () => {
    dragged?.classList.remove('dragged');
    dragged = null;
    showDrop(undefined);
  });

  list.addEventListener('keydown', (event) => {
    const direction = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const header = event.target.closest('.module-header');
    if (!direction || !header || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const modules = shown();
    const from = modules.indexOf(header.parentElement);
    if (!modules[from + direction]) return;
    move(modules[from], modules[direction < 0 ? from - 2 : from + 1] ?? null);
    header.scrollIntoView({ block: 'nearest' });
  });
}

/**
 * Runs the Main and Modules tabs in `container`, the Inspector: Main shows the Modules the user has added, in the user's order,
 * and the Module library lists all of them. Calls `onChange` with the new Develop settings whenever the user changes one, and
 * when they remove a Module, which resets its Adjustments, with its id too. Calls `onLayout` when a Module is added, removed,
 * moved, collapsed or expanded.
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
  const main = new Set(savedLayout.main);

  const change = (changes) => {
    developSettings = { ...developSettings, ...changes };
    onChange(developSettings);
  };
  const entries = MODULES.map((entry) => {
    const { id, title } = entry;
    const module = new (entry.toneCurve ? ToneCurveModule : SliderModule)(entry, change, () => photo);
    module.expanded = savedLayout.expanded.includes(id);
    module.element.addEventListener('toggle', saveLayout);
    // Neither button takes a double-click's second click: another Module's cross, or Add, is under the cursor by then.
    module.removeButton.addEventListener('click', (event) => {
      if (event.detail < 2) remove(id, module);
    });
    const row = document.createElement('li');
    const rowButton = document.createElement('button');
    rowButton.type = 'button';
    rowButton.className = 'button-primary';
    rowButton.addEventListener('click', (event) => {
      if (event.detail > 1) return;
      if (main.has(id)) remove(id, module);
      else setInMain(id, true);
    });
    row.append(title, rowButton);
    library.append(row);
    return { id, title, module, row, rowButton };
  });
  // The elements' order, hidden ones included, is the Modules' order in Main.
  for (const id of savedLayout.order) mainList.append(entries.find((entry) => entry.id === id).module.element);
  const modules = entries.map(({ module }) => module);
  const toneCurve = modules.find((module) => module instanceof ToneCurveModule);
  const colorMixer = entries.find(({ id }) => id === 'colorMixer').module;

  /** Shows which Modules are in Main, on both tabs. */
  function showMain() {
    for (const { id, title, module, rowButton } of entries) {
      const added = main.has(id);
      module.element.hidden = !added;
      rowButton.classList.toggle('remove', added);
      rowButton.textContent = added ? 'Remove' : 'Add';
      rowButton.ariaLabel = `${rowButton.textContent} ${title}`;
    }
    emptyMain.hidden = main.size > 0;
  }

  function saveLayout() {
    const order = [...mainList.children].map((element) => entries.find(({ module }) => module.element === element).id);
    const expanded = entries.filter(({ module }) => module.expanded).map(({ id }) => id);
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ order, main: [...main], expanded }));
    onLayout();
  }

  /** Adds the Module `id` to Main, or takes it out without resetting its Adjustments. */
  function setInMain(id, added) {
    if (added) main.add(id);
    else main.delete(id);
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
  makeReorderable(mainList, saveLayout);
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
    mixerTab: () => (main.has('colorMixer') && colorMixer.expanded ? colorMixer.openTab : null),

    /** Changes the Color Mixer's Adjustments in `changes`, by key, as if the user had moved their sliders. */
    changeMixer(changes) {
      change(changes);
      colorMixer.show(developSettings);
    },

    /** Draws the Histogram's counts behind the Tone Curve, or nothing for null. */
    showCounts: (counts) => toneCurve.showCounts(counts),
  };
}
