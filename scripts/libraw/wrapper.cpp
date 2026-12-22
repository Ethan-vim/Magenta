// The only way into LibRaw. unpackRaw() reads a raw and puts what the app develops it from on the module's `raw` object, whose
// fields src/renderer/raw.js lists. LibRaw only unpacks here: nothing is developed, and black isn't subtracted.
#include <cmath>
#include <cstring>
#include <ctime>
#include <memory>
#include <numeric>
#include <vector>

#include <emscripten.h>

#include "internal/libraw_cxx_defs.h"

EM_JS_DEPS(wrapper, "$UTF8ToString");

EM_JS(void, putText, (const char *name, const char *text), { Module.raw[UTF8ToString(name)] = UTF8ToString(text); });
EM_JS(void, putNumber, (const char *name, double value), { Module.raw[UTF8ToString(name)] = value; });
EM_JS(void, putNumbers, (const char *name, const double *values, int count), {
  Module.raw[UTF8ToString(name)] = Array.from(HEAPF64.subarray(values >>> 3, (values >>> 3) + count));
});
EM_JS(void, putBytes, (const char *name, const void *bytes, int count), {
  Module.raw[UTF8ToString(name)] = HEAPU8.slice(bytes >>> 0, (bytes >>> 0) + count);
});
EM_JS(void, putValues, (const ushort *values, double count), {
  Module.raw.values = HEAPU16.slice(values >>> 1, (values >>> 1) + count);
});

typedef double Matrix[3][3];

static void multiply(const Matrix a, const Matrix b, Matrix product) {
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++) product[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
}

static bool invert(const Matrix m, Matrix inverse) {
  double determinant = 0;
  for (int i = 0; i < 3; i++) determinant += m[0][i] * (m[1][(i + 1) % 3] * m[2][(i + 2) % 3] - m[1][(i + 2) % 3] * m[2][(i + 1) % 3]);
  if (std::fabs(determinant) < 1e-9) return false;
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++)
      inverse[j][i] = (m[(i + 1) % 3][(j + 1) % 3] * m[(i + 2) % 3][(j + 2) % 3] - m[(i + 1) % 3][(j + 2) % 3] * m[(i + 2) % 3][(j + 1) % 3]) / determinant;
  return true;
}

class Unpacker : public LibRaw {
  libraw_iparams_t &photo = imgdata.idata;
  libraw_colordata_t &color = imgdata.color;
  libraw_image_sizes_t &sizes = imgdata.sizes;

  // How the sensor's pixels are laid out, or null if they are laid out in a way the app doesn't develop.
  const char *layout() {
    if (libraw_internal_data.internal_output_params.fuji_width || libraw_internal_data.unpacker_data.fuji_layout) return nullptr;
    if (photo.is_foveon) return nullptr;
    if (!photo.filters) return photo.colors == 1 ? "monochrome" : photo.colors == 3 ? "linear" : nullptr;
    if (photo.colors != 3) return nullptr;
    if (photo.filters == LIBRAW_XTRANS) return "x-trans";
    if (photo.filters < 1000) return nullptr;
    int counts[4] = {0, 0, 0, 0};
    for (int row = 0; row < 8; row++)
      for (int col = 0; col < 2; col++) {
        if (FC(row, col) != FC(row % 2, col)) return nullptr;
        counts[FC(row, col)]++;
      }
    return counts[0] == 4 && counts[2] == 4 ? "bayer" : nullptr;
  }

  void putDetails() {
    const libraw_imgother_t &shot = imgdata.other;
    const libraw_gps_info_t &gps = shot.parsed_gps;
    putText("make", photo.make);
    putText("model", photo.model);
    putText("lens", imgdata.lens.Lens[0] ? imgdata.lens.Lens : imgdata.lens.makernotes.Lens);
    putNumber("iso", shot.iso_speed);
    putNumber("exposureTime", shot.shutter);
    putNumber("aperture", shot.aperture);
    putNumber("focalLength", shot.focal_len);
    if (shot.timestamp > 0) {
      // The camera's own clock: build.sh has LibRaw read it as UTC, so that the computer's time zone doesn't move it.
      char text[20];
      strftime(text, sizeof text, "%Y:%m:%d %H:%M:%S", gmtime(&shot.timestamp));
      putText("dateTaken", text);
    }
    const auto degrees = [](const float *parts) { return parts[0] + parts[1] / 60.0 + parts[2] / 3600.0; };
    if ((gps.latref == 'N' || gps.latref == 'S') && (gps.longref == 'E' || gps.longref == 'W')) {
      putNumber("latitude", degrees(gps.latitude) * (gps.latref == 'S' ? -1 : 1));
      putNumber("longitude", degrees(gps.longitude) * (gps.longref == 'W' ? -1 : 1));
      putNumber("altitude", gps.altitude * (gps.altref == 1 ? -1.0 : 1.0));
    }
  }

  void putMultipliers() {
    double multipliers[4];
    const bool applied = color.as_shot_wb_applied & LIBRAW_ASWB_APPLIED; // the camera did it, as in Nikon's sRAW
    const bool corrected = color.as_shot_wb_applied & LIBRAW_ASWB_USE_CORRECTION;
    const bool known = color.cam_mul[0] > 0.00001f && color.cam_mul[2] > 0.00001f;
    for (int c = 0; c < 4; c++)
      multipliers[c] = applied ? (corrected ? color.as_shot_wb_corr[c] : 1) : known ? color.cam_mul[c] : color.pre_mul[c];
    if (multipliers[1] <= 0) multipliers[1] = 1;
    if (multipliers[3] <= 0) multipliers[3] = multipliers[1]; // most cameras have one for both greens
    putNumbers("multipliers", multipliers, 4);
  }

  void putMatrices() {
    if (libraw_internal_data.internal_output_params.raw_color) return; // LibRaw doesn't know the camera
    Matrix toSrgb, toXyz, fromSrgb, fromXyz;
    for (int i = 0; i < 9; i++) toSrgb[i / 3][i % 3] = color.rgb_cam[i / 3][i % 3];
    putNumbers("cameraToSrgb", *toSrgb, 9);
    if (!photo.dng_version && color.cam_xyz[0][0] != 0) {
      for (int i = 0; i < 9; i++) fromXyz[i / 3][i % 3] = color.cam_xyz[i / 3][i % 3];
    } else {
      // LibRaw keeps only what it made of a DNG's matrix in cam_xyz_coeff(), so that is undone.
      if (!invert(LibRaw_constants::xyz_rgb, toXyz) || !invert(toSrgb, fromSrgb)) return;
      multiply(fromSrgb, toXyz, fromXyz);
      for (int i = 0; i < 9; i++) fromXyz[i / 3][i % 3] /= color.pre_mul[i / 3] > 0 ? color.pre_mul[i / 3] : 1;
    }
    putNumbers("xyzToCamera", *fromXyz, 9);
  }

  // The colours of the sensor's pixels, from the visible area's top left, and the black level of each. Both repeat over the
  // whole area. A linear raw has a level for each of its values.
  void putPattern(int side, int samples) {
    std::vector<double> pattern, black;
    if (samples == 1 && side > 1)
      for (int i = 0; i < side * side; i++) pattern.push_back(fcol(i / side, i % side));
    putNumber("patternSize", side);
    putNumbers("pattern", pattern.data(), pattern.size());

    const bool repeats = color.cblack[4] && color.cblack[5];
    const int rows = repeats ? color.cblack[4] : 1, cols = repeats ? color.cblack[5] : 1;
    const int down = std::lcm(rows, side), across = std::lcm(cols, side);
    for (int row = 0; row < down; row++)
      for (int col = 0; col < across; col++)
        for (int c = 0; c < samples; c++) {
          const double common = is_phaseone_compressed() ? 0 : color.cblack[samples > 1 ? c : side > 1 ? fcol(row, col) : 0];
          black.push_back(common + (repeats ? color.cblack[6 + row % rows * cols + col % cols] : 0));
        }
    const double blackSize[2] = {double(across), double(down)};
    putNumbers("blackSize", blackSize, 2);
    putNumbers("black", black.data(), black.size());
  }

  // Moves the visible area's `samples` values per pixel to the start of `values`, whose rows are `stride` pixels apart.
  void putVisible(ushort *values, size_t stride, int samples) {
    const size_t width = std::min<int>(sizes.width, sizes.raw_width - sizes.left_margin);
    const size_t height = std::min<int>(sizes.height, sizes.raw_height - sizes.top_margin);
    for (size_t row = 0; row < height; row++)
      memmove(values + row * width * samples, values + ((row + sizes.top_margin) * stride + sizes.left_margin) * samples, width * samples * sizeof *values);
    putNumber("width", width);
    putNumber("height", height);
    putValues(values, double(width) * height * samples);
  }

  const char *read(const void *file, size_t size) {
    imgdata.rawparams.max_raw_memory_mb = 4095; // all that WebAssembly can have
    const bool isX3f = size > 4 && !memcmp(file, "FOVb", 4); // LibRaw's decoder of Sigma Foveon raws isn't built in
    if (isX3f) return "layout";
    if (open_buffer(file, size) != LIBRAW_SUCCESS) return "unreadable";
    putDetails();
    if (photo.dng_version && libraw_internal_data.unpacker_data.tiff_compress == 52546) return "jpeg-xl";
    const char *known = layout();
    if (!known) return "layout";
    putText("layout", known);
    if (strcmp(known, "monochrome")) putMatrices();
    if (unpack() != LIBRAW_SUCCESS) return "unreadable";

    libraw_rawdata_t &data = imgdata.rawdata;
    adjust_bl();
    if (is_phaseone_compressed() && data.raw_image) {
      // Its black level differs across the sensor, and its other corrections come after it.
      phase_one_allocate_tempbuffer();
      if (!data.raw_image || phase_one_subtract_black((ushort *)data.raw_alloc, data.raw_image) || phase_one_correct()) return "unreadable";
      color.maximum -= color.black;
    }
    putMultipliers();
    putNumber("white", color.maximum);
    double linearMax[4];
    std::copy(color.linear_max, color.linear_max + 4, linearMax);
    putNumbers("linearMax", linearMax, 4);
    putNumber("flip", sizes.flip);
    for (int i = 1; i < 3; i++) {
      const libraw_dng_rawopcode_t &opcodes = color.dng_levels.rawopcodes[i];
      if (opcodes.data) putBytes(i == 1 ? "opcodeList2" : "opcodeList3", opcodes.data, opcodes.len);
    }

    // A linear raw keeps a spare fourth value per pixel, as LibRaw stores it and as GPU textures need it.
    const bool linear = !strcmp(known, "linear");
    putPattern(linear || !strcmp(known, "monochrome") ? 1 : !strcmp(known, "bayer") ? 2 : 6, linear ? 4 : 1);
    if (!linear) {
      if (!data.raw_image) return "unreadable";
      putVisible(data.raw_image, sizes.raw_pitch / 2, 1);
    } else if (data.color4_image) {
      putVisible(*data.color4_image, sizes.raw_pitch / 8, 4);
    } else if (data.color3_image) {
      const size_t stride = sizes.raw_pitch / 6, count = stride * sizes.raw_height;
      std::unique_ptr<ushort[]> spaced(new ushort[count * 4]());
      for (size_t i = 0; i < count; i++) memcpy(&spaced[i * 4], data.color3_image[i], 3 * sizeof(ushort));
      putVisible(spaced.get(), stride, 4);
    } else return "unreadable";
    return nullptr;
  }

public:
  void unpackAll(const void *file, size_t size) {
    const char *refused = "unreadable";
    try {
      refused = read(file, size);
    } catch (...) { // out of memory, as LibRaw catches its own
    }
    if (refused) putText("refused", refused);
  }
};

extern "C" EMSCRIPTEN_KEEPALIVE void unpackRaw(const void *file, size_t size) {
  std::unique_ptr<Unpacker>(new Unpacker)->unpackAll(file, size);
}
