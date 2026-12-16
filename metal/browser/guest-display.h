#ifndef WORS_GUEST_BROWSER_DISPLAY_H
#define WORS_GUEST_BROWSER_DISPLAY_H

#include "frame.h"

int wors_browser_present_guest(const uint8_t *pixels, size_t size, size_t stride,
                               size_t width, size_t height);

#endif
