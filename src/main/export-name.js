// What an exported file is called, and the format that follows from its name.
const path = require('node:path');

const FORMATS = [
  { name: 'JPEG', type: 'image/jpeg', extensions: ['jpg', 'jpeg'] },
  { name: 'PNG', type: 'image/png', extensions: ['png'] },
];

/** The format that `name`'s extension stands for, or undefined if it's unknown or missing. */
function formatOf(name) {
  const extension = path.extname(name).slice(1).toLowerCase();
  return FORMATS.find(({ extensions }) => extensions.includes(extension));
}

/** The formats to offer, with the original's first. */
function formatsFor(originalName) {
  const original = formatOf(originalName) ?? FORMATS[0];
  return [original, ...FORMATS.filter((format) => format !== original)];
}

/** beach.jpg → beach-edited.jpg, or beach-edited-2.jpg and so on if `isTaken` says that name is. beach.webp → beach-edited.jpg. */
function suggestName(originalName, isTaken) {
  const { name, ext: originalExt } = path.parse(originalName);
  const ext = formatOf(originalName) ? originalExt : `.${FORMATS[0].extensions[0]}`;
  const edited = `${name.replace(/-edited(-\d+)?$/, '')}-edited`;
  let suggested = edited + ext;
  for (let number = 2; isTaken(suggested); number++) suggested = `${edited}-${number}${ext}`;
  return suggested;
}

/** The format for a chosen name. If its extension gives none, the original's format and extension are used. */
function resolveName(chosenName, originalName) {
  const format = formatOf(chosenName);
  if (format) return { name: chosenName, format };
  const [original] = formatsFor(originalName);
  return { name: `${chosenName}.${original.extensions[0]}`, format: original };
}

module.exports = { formatsFor, suggestName, resolveName };
