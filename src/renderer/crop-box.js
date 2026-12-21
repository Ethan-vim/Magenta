// The Crop box in the Toolbar, on show in Crop mode: the Straighten slider, the turns and flips, the frame's shape, a swap of
// portrait and landscape, Reset and Done.
import { SHAPES, STRAIGHTEN, flip, hasShape, ratioOf, shapeOf, straighten, turn, turned, wholePhoto, withRatio } from './crop.js';
import { Slider } from './modules.js';

/**
 * Runs everything in `box`, the Crop box.
 * @param {HTMLElement} box
 * @param {(crop: object) => void} onCrop called with the new Crop whenever the user changes it here
 * @param {() => void} onDone called when the user picks Done
 */
export function createCropBox(box, onCrop, onDone) {
  /** The photo and Crop on show, or null outside Crop mode. */
  let shown = null;
  let shape = 'Free';
  /**
   * The Crop before it was last straightened, and after. Straightening it further starts from the first again, so the frame
   * grows back as the slider does.
   */
  let straightened = null;

  const slider = new Slider(STRAIGHTEN, undefined, (angle) => {
    if (!shown) return; // typed for a photo that another has replaced
    const { photo, crop } = shown;
    const from = crop === straightened?.to ? straightened.from : crop;
    straightened = { from, to: straighten(from, angle, ratioOf(shape, from, photo), photo) };
    onCrop(straightened.to);
  });
  box.querySelector('.crop-turns').prepend(slider.element);
  for (const [id, ways] of [
    ['crop-turn-left', [turn, turn, turn]],
    ['crop-turn-right', [turn]],
    ['crop-flip-across', [flip]],
    ['crop-flip-down', [flip, turn, turn]],
  ]) {
    box.querySelector(`#${id}`).addEventListener('click', () => {
      onCrop(ways.reduce((crop, way) => way(crop, shown.photo), shown.crop));
    });
  }

  const radios = SHAPES.map((value) => {
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'crop-shape', value });
    radio.addEventListener('change', () => {
      shape = value;
      const { photo, crop } = shown;
      // The other shapes turn like the frame, but this one is the photo's own.
      const { width, height } = turned(photo, crop);
      const ratio = shape === 'Original' ? width / height : ratioOf(shape, crop, photo);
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
      slider.show(crop.angle);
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
