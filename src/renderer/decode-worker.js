// Decodes a photo that the browser can't, away from the page so that it doesn't freeze. decode.js starts one per photo.
import { readRaw } from './raw.js';
import { readTiff } from './tiff.js';

onmessage = async ({ data: { bytes, name, maxSide } }) => {
  try {
    const photo = await (/\.tiff?$/i.test(name) ? readTiff(bytes, maxSide) : readRaw(bytes));
    postMessage({ photo }, [(photo.pixels ?? photo.values).buffer]);
  } catch (error) {
    postMessage({ cause: error.cause?.reason && error.cause }); // DecompressionStream's own errors can have a cause too
  }
};
