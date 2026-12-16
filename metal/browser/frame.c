#include "frame.h"

int wors_browser_present(const uint8_t *pixels, size_t size, size_t stride,
                         size_t width, size_t height, size_t target_width,
                         size_t target_height, wors_browser_row row, void *context)
{
    if (!pixels || !row || !width || !height || !target_width || !target_height ||
        width > stride / 4 || height > size / stride)
        return 0;

    const size_t visible_width = width < target_width ? width : target_width;
    const size_t visible_height = height < target_height ? height : target_height;
    uint8_t rgbx[1024][4];
    for (size_t y = 0; y < visible_height; ++y) {
        for (size_t x = 0; x < visible_width;) {
            size_t count = visible_width - x;
            if (count > sizeof rgbx / sizeof rgbx[0])
                count = sizeof rgbx / sizeof rgbx[0];
            const uint8_t *source = pixels + y * stride + x * 4;
            for (size_t column = 0; column < count; ++column, source += 4) {
                rgbx[column][0] = source[2];
                rgbx[column][1] = source[1];
                rgbx[column][2] = source[0];
                rgbx[column][3] = 0;
            }
            if (!row(context, x, y, &rgbx[0][0], count))
                return 0;
            x += count;
        }
    }
    return 1;
}
