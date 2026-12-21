const test = require('node:test');
const assert = require('node:assert/strict');
const { createSteps } = require('../../src/renderer/steps.js');

const at = (exposure) => ({ exposure, pointCurve: [[0, 0], [255, 255]] });
// Changes `steps` through each of `values`, as a drag from the first to the last does, and lets go.
function drag(steps, ...values) {
  for (let i = 1; i < values.length; i++) steps.change(at(values[i - 1]), at(values[i]));
  steps.end();
}

test('a whole drag is one Step, which Undo takes back and Redo brings back', () => {
  const steps = createSteps();
  assert.equal(steps.canUndo(), false);
  assert.equal(steps.undo(), undefined);
  drag(steps, 0, 10, 20, 30);
  assert.equal(steps.canUndo(), true);
  assert.equal(steps.canRedo(), false);

  assert.deepEqual(steps.undo().before, at(0));
  assert.equal(steps.canUndo(), false);
  assert.equal(steps.canRedo(), true);
  assert.deepEqual(steps.redo().after, at(30));
  assert.equal(steps.canUndo(), true);
  assert.equal(steps.canRedo(), false);
  assert.equal(steps.redo(), undefined);
});

test('Steps are undone from the newest and redone from the oldest', () => {
  const steps = createSteps();
  drag(steps, 0, 10);
  drag(steps, 10, 15, 20);
  assert.deepEqual(steps.undo().before, at(10));
  assert.deepEqual(steps.undo().before, at(0));
  assert.deepEqual(steps.redo().after, at(10));
  assert.deepEqual(steps.redo().after, at(20));
});

test('a new change clears Redo, but one that changes nothing does not', () => {
  const steps = createSteps();
  drag(steps, 0, 10);
  steps.undo();
  drag(steps, 0, 0);
  assert.equal(steps.canRedo(), true);
  assert.equal(steps.canUndo(), false);
  drag(steps, 0, 5);
  assert.equal(steps.canRedo(), false);
  assert.deepEqual(steps.undo().before, at(0));
});

test('a drag that ends where it started is no Step, but one that only passes there is', () => {
  const steps = createSteps();
  drag(steps, 0, 10);
  drag(steps, 10, 20, 10);
  assert.deepEqual(steps.undo().before, at(0));
  assert.equal(steps.canUndo(), false);

  drag(steps, 0, 20, 0, 30);
  assert.deepEqual(steps.undo(), { before: at(0), after: at(30), removed: undefined });
  assert.equal(steps.canUndo(), false);
});

test('a double-click carries on the Step of its first click', () => {
  const steps = createSteps();
  drag(steps, 0, 10);
  steps.end(); // the first press
  steps.change(at(10), at(20));
  steps.end(); // the second press
  steps.resume();
  steps.change(at(20), at(0));
  assert.deepEqual(steps.undo().before, at(10));
  assert.deepEqual(steps.undo().before, at(0));

  // With no change at the first press there is nothing to carry on.
  drag(steps, 0, 10);
  steps.end();
  steps.end();
  steps.resume();
  steps.change(at(10), at(0));
  assert.deepEqual(steps.undo().before, at(10));
});

test('undoing in the middle of a drag ends its Step', () => {
  const steps = createSteps();
  steps.change(at(0), at(10));
  steps.undo();
  steps.change(at(0), at(12));
  assert.deepEqual(steps.undo().before, at(0));
  assert.equal(steps.canUndo(), false);
});

test('removing a Module is always a Step of its own, even at its defaults', () => {
  const steps = createSteps();
  steps.change(at(0), at(10));
  steps.change(at(10), at(0), 'basic');
  steps.change(at(0), at(0), 'detail');
  assert.equal(steps.undo().removed, 'detail');
  assert.deepEqual(steps.undo(), { before: at(10), after: at(0), removed: 'basic' });
  assert.deepEqual(steps.undo().before, at(0));
  assert.equal(steps.redo().removed, undefined);
  assert.equal(steps.redo().removed, 'basic');
});
