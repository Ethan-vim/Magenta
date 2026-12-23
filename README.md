<div align="center">

[![macOS 13 or newer, Apple silicon](https://img.shields.io/badge/macOS-13%2B%20Apple%20silicon-e5189b)](#mac)
[![Windows 10 or newer, 64-bit](https://img.shields.io/badge/Windows-10%2B%2064--bit-e5189b)](#windows)
[![License](https://img.shields.io/github/license/Ethan-vim/Magenta?label=license&color=e5189b)](LICENSE)
[![Owner: Ethan-vim](https://img.shields.io/badge/owner-Ethan--vim-e5189b)](https://github.com/Ethan-vim)

# Magenta
A free opensource ez to use photo editor<br>
built with Electron and WebGPU.

<p><img src="assets/icon.svg" alt="Magenta's logo, a magenta camera aperture" width="128"></p>

<p><img src="assets/screenshot.webp" alt="Magenta with a photo of a red motorcycle open, and its Histogram, Basic and Tone Curve controls on the right"></p>

<sub>Photo: Jakob Rohrbach, <a href="https://www.jaro.ch">www.jaro.ch</a>. Not covered by Magenta's license.</sub>

</div>

## Download
Get the newest version from the [Releases page](https://github.com/Ethan-vim/Magenta/releases). It needs a graphics card and driver that support WebGPU.

Magenta isn't signed with a paid certificate, so your computer warns you the first time. Only get past the warning for a file from that page.

### Mac
For Apple silicon (M1 or newer), with macOS 13 or newer:
1. Open the `.dmg` and <strong>drag Magenta onto Applications</strong>.
2. Open Magenta from Applications. macOS says it can't check it, so click **Done**.
3. Open **System Settings > Privacy & Security**, scroll down to the message about Magenta and click **Open Anyway**.

### Windows
For 64-bit Windows 10 or newer:
1. Open the `.exe`. If Windows says it protected your PC, click **More info**, then **Run anyway**.
2. Follow the installer. It installs Magenta just for you, so it needs no administrator.

## Run from source
### Requirements
- [Git](https://git-scm.com/downloads)
- [Node.js](https://nodejs.org/en/download) 22.13 or newer (check with `node --version`)
- A graphics card and driver that support WebGPU

### Steps
1. Download and clone Magenta:
   ```bash
   git clone https://github.com/Ethan-vim/Magenta.git
   cd Magenta
   npm install
   ```
2. Start it from the `Magenta` folder:
   ```bash
   npm start
   ```
## Raw photos
Magenta reads raw photos with [LibRaw](https://www.libraw.org), used under the GNU LGPL 2.1. Its licence, and those of the zlib and Independent JPEG Group code inside it, are in [LICENSES.txt](/src/renderer/vendor/LICENSES.txt).

LibRaw comes already built, in `src/renderer/vendor/`. Rebuild it only to move to a newer LibRaw or to change `scripts/libraw/wrapper.cpp`, on a Mac or Linux with Git and Python 3. The script downloads its tools (1.7 GB) into the folder you give it, which you can delete afterwards:
```bash
scripts/libraw/build.sh ~/libraw-build
```
To move to a newer LibRaw, first change `LIBRAW_COMMIT` in that script. Then run `npm test` and commit the rebuilt files.

## Contributions
See [CONTRIBUTING.md](/CONTRIBUTING.md) for details