#include "guest-display.h"
#include "../user-api.h"

static int present_row(void *context, size_t x, size_t y, const uint8_t *rgbx, size_t count)
{
    (void)context;
    return wors_call(WORS_PRESENT_ROW, (uintptr_t)rgbx, x, y, count) == (intptr_t)count;
}

int wors_browser_present_guest(const uint8_t *pixels, size_t size, size_t stride,
                               size_t width, size_t height)
{
    const uint64_t dimensions = (uint64_t)wors_call(WORS_DISPLAY_SIZE, 0, 0, 0, 0);
    return wors_browser_present(pixels, size, stride, width, height, (uint32_t)dimensions,
                               dimensions >> 32, present_row, NULL);
}
