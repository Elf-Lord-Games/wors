#include "user-api.h"

int demo_display(const void *supervisor_address)
{
    const uint64_t dimensions = (uint64_t)wors_call(WORS_DISPLAY_SIZE, 0, 0, 0, 0);
    const uint32_t width = (uint32_t)dimensions;
    if (width < 16 || (dimensions >> 32) < 14)
        return 1;

    uint8_t row[8][4];
    static const uint8_t colors[2][4] = {{247, 43, 129, 0}, {23, 212, 252, 0}};
    for (size_t x = 0; x < 8; ++x) {
        for (size_t channel = 0; channel < 4; ++channel)
            row[x][channel] = colors[x % 2][channel];
    }

    if (wors_call(WORS_PRESENT_ROW, (uintptr_t)row, width, 8, 8) != -22 ||
        wors_call(WORS_PRESENT_ROW, (uintptr_t)supervisor_address, 8, 8, 8) != -14)
        return 0;

    for (uint32_t y = 8; y < 14; ++y) {
        if (wors_call(WORS_PRESENT_ROW, (uintptr_t)row, 8, y, 8) != 8)
            return 0;
    }
    return 1;
}
