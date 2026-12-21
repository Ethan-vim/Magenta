/**
 * The open Document's Steps, for Undo and Redo. A Step is { before, after, removed }: the Develop settings and Crop before
 * and after it, and the id of the Module it took out of Main, if it did.
 */
export function createSteps() {
  let undoable = [];
  let redoable = [];
  /** The Step that a drag or a held key is still making, or null. */
  let current = null;
  /** The Step that the last end() ended, or null. */
  let ended = null;

  return {
    /** Adds a change to the current Step, or starts one. Removing a Module is always a Step of its own. */
    change(before, after, removed) {
      if (!removed && same(before, after)) return;
      redoable = [];
      if (!current || removed) current = { before, removed };
      if (undoable.at(-1) === current) undoable.pop();
      current.after = after;
      if (removed || !same(current.before, after)) undoable.push(current); // or a drag came back to where it started
      if (removed) current = null;
    },

    /** The next change starts a new Step. */
    end() {
      ended = current;
      current = null;
    },

    /** Takes back an end() with no change after it: the next change carries on the Step it ended. */
    resume() {
      current ??= ended;
    },

    canUndo: () => undoable.length > 0,
    canRedo: () => redoable.length > 0,

    /** Takes back the last Step and returns it, or undefined if there is none. */
    undo() {
      current = null;
      const step = undoable.pop();
      if (step) redoable.push(step);
      return step;
    },

    /** Brings back the Step last taken back and returns it, or undefined if there is none. */
    redo() {
      current = null;
      const step = redoable.pop();
      if (step) undoable.push(step);
      return step;
    },
  };
}

// A curve's value is its points, so compare by content.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
