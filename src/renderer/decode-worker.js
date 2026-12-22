// Decodes a photo that the browser can't, away from the page so that it doesn't freeze. decode.js starts one per photo.
import { readTiff } from './tiff.js';

onmessage = async ({ data: { bytes, maxSide } }) => {
  try {
    const photo = await readTiff(bytes, maxSide);
    postMessage({ photo }, [photo.pixels.buffer]);
  } catch (error) {
    postMessage({ cause: error.cause?.reason && error.cause }); // DecompressionStream's own errors can have a cause too
  }
};
