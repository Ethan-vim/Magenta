// Turns a photo's file into pixels, with the browser's own decoder or, for a TIFF, in a Worker.

/** The Worker of the photo that is still being decoded, or null. */
let decoding = null;

/**
 * Decodes the `bytes` of the file called `name` for pipeline.load(): a bitmap, or what readTiff() gives. Takes the bytes,
 * so they can't be used again. Ends the Worker of the last call if it's still running, whose promise then never settles.
 * Throws if the bytes can't be decoded, with the `cause` that readTiff() gives.
 */
export async function decode(bytes, name, maxSide) {
  decoding?.terminate();
  decoding = null;
  if (!/\.tiff?$/i.test(name)) return createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none' });
  const worker = new Worker('decode-worker.js', { type: 'module' });
  decoding = worker;
  const { photo, cause } = await new Promise((resolve) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = () => resolve({}); // the Worker itself failed, such as by running out of memory
    worker.postMessage({ bytes, maxSide }, [bytes.buffer]);
  });
  worker.terminate(); // frees its memory now
  if (!photo) throw new Error('Not decoded', { cause });
  return photo;
}
