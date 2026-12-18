#include "wpe-display.h"
#include <wpe/headless/wpe-headless.h>
#include <wpe/wpe-platform.h>

WebKitWebView *wors_wpe_create_browser(GError **error)
{
    g_autoptr(WPEDisplay) display = wpe_display_headless_new();
    if (!wpe_display_connect(display, error))
        return NULL;
#ifdef __wors__
    wpe_display_set_primary(display);
    g_autoptr(WebKitSettings) settings = webkit_settings_new();
    g_autoptr(WebKitNetworkSession) session = webkit_network_session_new_ephemeral();
    return g_object_new(WEBKIT_TYPE_WEB_VIEW, "display", display, "settings", settings, "network-session", session, NULL);
#else
    return g_object_new(WEBKIT_TYPE_WEB_VIEW, "display", display, NULL);
#endif
}

static void render_frame(WPEView *view, WPEBuffer *buffer, gpointer data)
{
    (void)view;
    struct wors_wpe_display *output = data;
    int success = 0;
    const int width = wpe_buffer_get_width(buffer);
    const int height = wpe_buffer_get_height(buffer);
    if (width > 0 && height > 0 && WPE_IS_BUFFER_SHM(buffer)) {
        WPEBufferSHM *software = WPE_BUFFER_SHM(buffer);
        if (wpe_buffer_shm_get_format(software) == WPE_PIXEL_FORMAT_ARGB8888) {
            gsize size;
            GBytes *bytes = wpe_buffer_shm_get_data(software);
            const uint8_t *pixels = g_bytes_get_data(bytes, &size);
            success = wors_browser_present(pixels, size, wpe_buffer_shm_get_stride(software),
                                           (size_t)width, (size_t)height, output->width,
                                           output->height, output->row, output->context);
        }
    }
    if (output->frame_ready)
        output->frame_ready(output->context, success);
}

gulong wors_wpe_attach_display(WebKitWebView *browser, struct wors_wpe_display *output)
{
    WPEView *view = webkit_web_view_get_wpe_view(browser);
    return view ? g_signal_connect(view, "buffer-rendered", G_CALLBACK(render_frame), output) : 0;
}
