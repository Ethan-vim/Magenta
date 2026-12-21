// The Crop box in the Toolbar, on show in Crop mode: the frame's shape, a swap of portrait and landscape, Reset and Done.
import { SHAPES, hasShape, ratioOf, shapeOf, wholePhoto, withRatio } from './crop.js';

/**
 * Runs everything in `box`, the Crop box.
 * @param {HTMLElement} box
 * @param {(crop: object) => void} onCrop called with the new Crop when the user picks a shape, swaps it or resets it
 * @param {() => void} onDone called when the user picks Done
 */
export function createCropBox(box, onCrop, onDone) {
  /** The photo and Crop on show, or null outside Crop mode. */
  let shown = null;
  let shape = 'Free';

  const radios = SHAPES.map((value) => {
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'crop-shape', value });
    radio.addEventListener('change', () => {
      shape = value;
      const { photo, crop } = shown;
      // The other shapes turn like the frame, but this one is the photo's own.
      const ratio = shape === 'Original' ? photo.width / photo.height : ratioOf(shape, crop, photo);
      onCrop(withRatio(crop, ratio, photo));
    });
    const label = document.createElement('label');
    label.append(radio, value);
    box.querySelector('.crop-shapes').append(label);
    return radio;
  });
  box.querySelector('#crop-swap').addEventListener('click', () => {
    const { photo, crop } = shown;
    onCrop(withRatio(crop, 1 / (ratioOf(shape, crop, photo) ?? crop.width / crop.height), photo));
  });
  box.querySelector('#crop-reset').addEventListener('click', () => onCrop(wholePhoto(shown.photo)));
  box.querySelector('#crop-done').addEventListener('click', onDone);

  return {
    /** Shows the box for `crop` of `photo`, and returns the shape its frame holds: the one picked, while the Crop has it. */
    show(photo, crop) {
      if (!shown || !hasShape(crop, shape, photo)) shape = shapeOf(crop, photo);
      shown = { photo, crop };
      for (const radio of radios) radio.checked = radio.value === shape;
      box.hidden = false;
      return shape;
    },

    hide() {
      shown = null;
      box.hidden = true;
    },
  };
}
