#!/bin/bash
# Rebuilds src/renderer/vendor/ from LibRaw's source. Only needed to move to a newer LibRaw or to change wrapper.cpp.
# Usage: scripts/libraw/build.sh FOLDER, where FOLDER is for the downloads: 1.7 GB, which can be deleted afterwards.
set -euo pipefail

LIBRAW_COMMIT=4d9bd21acdf328c23479d71417e74c61def00040 # LibRaw snapshot 202611
EMSDK_COMMIT=5ae2b4675db7bf3f066f9b2c74f6e45837e2c0dd
EMSCRIPTEN=7.0.5 # its ports pin zlib and libjpeg

here=$(cd "$(dirname "$0")" && pwd)
vendor=$here/../../src/renderer/vendor
mkdir -p "${1:?Usage: build.sh FOLDER}" "$vendor"
cd "$1"

fetch() { # folder, repository, commit
  [ -d "$1" ] || git init -q "$1"
  git -C "$1" cat-file -e "$3" 2>/dev/null || git -C "$1" fetch -q --depth 1 "https://github.com/$2" "$3"
  git -C "$1" checkout -q "$3"
}
fetch LibRaw LibRaw/LibRaw $LIBRAW_COMMIT
fetch emsdk emscripten-core/emsdk $EMSDK_COMMIT
emsdk/emsdk install $EMSCRIPTEN
emsdk/emsdk activate $EMSCRIPTEN
EMSDK_QUIET=1 source emsdk/emsdk_env.sh

# mktime=timegm: see dateTaken in wrapper.cpp. Node 22, which can run the unit tests, needs the older WebAssembly exceptions.
flags=(-O3 -msimd128 -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=1 --use-port=zlib --use-port=libjpeg -Wno-deprecated-declarations)
flags+=(-ILibRaw -DLIBRAW_NOTHREADS -DUSE_ZLIB -DUSE_JPEG -DUSE_JPEG8 -Dmktime=timegm)
rm -rf objects
mkdir objects
cp "$here/wrapper.cpp" objects/
# The files that end in _ph stand in for others in builds without developing. The linker leaves out what isn't used.
find LibRaw/src objects -name '*.cpp' ! -name '*_ph.cpp' ! -name libraw_c_api.cpp | sort |
  xargs -P 8 -I{} sh -c 'em++ "$@" -c "{}" -o "objects/$(basename "{}" .cpp).o"' sh "${flags[@]}"
em++ "${flags[@]}" objects/*.o -o "$vendor/libraw.js" \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=worker,node -sFILESYSTEM=0 -sDYNAMIC_EXECUTION=0 \
  -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=4MB \
  -sEXPORTED_FUNCTIONS=_unpackRaw,_malloc -sEXPORTED_RUNTIME_METHODS=HEAPU8
chmod -x "$vendor/libraw.wasm"

ports=emsdk/upstream/emscripten/cache/ports
{
  echo "libraw.js and libraw.wasm are built by scripts/libraw/build.sh from LibRaw (https://github.com/LibRaw/LibRaw),"
  echo "commit $LIBRAW_COMMIT, under the GNU LGPL 2.1, with Emscripten $EMSCRIPTEN. They include"
  echo "zlib and the Independent JPEG Group's libjpeg. The notices of all three follow."
  for notice in LibRaw/COPYRIGHT LibRaw/LICENSE.LGPL "$ports"/zlib/zlib-*/LICENSE "$ports"/libjpeg/jpeg-*/README; do
    printf '\n\n======== %s ========\n\n' "$(basename "$(dirname "$notice")")/$(basename "$notice")"
    cat "$notice"
  done
} > "$vendor/LICENSES.txt"
