#ifndef WORS_WPE_DISPLAY_H
#define WORS_WPE_DISPLAY_H

#include "frame.h"
#include <wpe/webkit.h>

struct wors_wpe_display {
    size_t width;
    size_t height;
    wors_browser_row row;
    void *context;
    void (*frame_ready)(void *context, int success);
};

/* Creates a WebKit browser that exports software frames through WPEPlatform. */
WebKitWebView *wors_wpe_create_browser(GError **error);

/* Keep output alive until the returned signal connection is disconnected. */
gulong wors_wpe_attach_display(WebKitWebView *browser, struct wors_wpe_display *output);

#endif
