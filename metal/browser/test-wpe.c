#include "wpe-display.h"
#include <stdio.h>
#include <string.h>

struct probe {
    GMainLoop *loop;
    int passed;
    uint8_t left[4];
    uint8_t right[4];
};

static int inspect_row(void *context, size_t x, size_t y, const uint8_t *rgbx, size_t count)
{
    struct probe *probe = context;
    if (x == 0 && y == 8 && count > 24) {
        memcpy(probe->left, rgbx + 8 * 4, sizeof probe->left);
        memcpy(probe->right, rgbx + 24 * 4, sizeof probe->right);
    }
    return 1;
}

static void frame_ready(void *context, int success)
{
    struct probe *probe = context;
    const uint8_t expected_left[4] = {193, 82, 34, 0};
    const uint8_t expected_right[4] = {19, 51, 92, 0};
    if (success && !memcmp(probe->left, expected_left, 4) &&
        !memcmp(probe->right, expected_right, 4)) {
        probe->passed = 1;
        g_main_loop_quit(probe->loop);
    }
}

static gboolean deadline(gpointer context)
{
    g_main_loop_quit(context);
    return G_SOURCE_CONTINUE;
}

int main(void)
{
    g_autoptr(GError) error = NULL;
    g_autoptr(WebKitWebView) browser = wors_wpe_create_browser(&error);
    if (!browser) {
        fprintf(stderr, "WPE display initialization failed: %s\n", error ? error->message : "unknown error");
        return 1;
    }
    g_autoptr(GMainLoop) loop = g_main_loop_new(NULL, FALSE);
    struct probe probe = {.loop = loop};
    struct wors_wpe_display output = {
        .width = 32, .height = 16, .row = inspect_row, .context = &probe, .frame_ready = frame_ready,
    };
    const gulong handler = wors_wpe_attach_display(browser, &output);
    if (!handler) {
        fputs("WPE failed to create a view\n", stderr);
        return 1;
    }
    const guint timeout = g_timeout_add_seconds(15, deadline, loop);
    webkit_web_view_load_html(browser,
        "<!doctype html><body style='margin:0;background:#13335c'>"
        "<script>const box=document.createElement('div');"
        "box.style.cssText='width:16px;height:16px;background:#c15222';"
        "document.body.append(box);</script>", NULL);
    g_main_loop_run(loop);
    g_source_remove(timeout);
    g_signal_handler_disconnect(webkit_web_view_get_wpe_view(browser), handler);
    if (!probe.passed) {
        fputs("No WPE software frame matched the page's expected pixels\n", stderr);
        return 1;
    }
    puts("WPE ran JavaScript and painted the expected DOM and CSS colors through the WOrS display adapter.");
    return 0;
}
