#ifndef WORS_BROWSER_FRAME_H
#define WORS_BROWSER_FRAME_H

#include <stddef.h>
#include <stdint.h>

typedef int (*wors_browser_row)(void *context, size_t x, size_t y,
                                const uint8_t *rgbx, size_t count);

/* Convert an opaque, little-endian WPE ARGB8888 software frame to RGBX. */
int wors_browser_present(const uint8_t *pixels, size_t size, size_t stride,
                         size_t width, size_t height, size_t target_width,
                         size_t target_height, wors_browser_row row, void *context);

#endif
