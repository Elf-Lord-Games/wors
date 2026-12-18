#include "wpe-display.h"
#include "../user-api.h"
#include <wpe/wpe-platform.h>
#include <stdio.h>
#include <string.h>

struct probe {
    GMainLoop *loop;
    WPEView *view;
    gboolean initial_frame;
    gboolean input_sent;
    gboolean passed;
    uint8_t left[4];
    uint8_t right[4];
};

static int present_row(void *context, size_t x, size_t y, const uint8_t *rgbx, size_t count)
{
    struct probe *probe = context;
    if (y == 14 && x <= 8 && 8 - x < count)
        memcpy(probe->left, rgbx + (8 - x) * 4, sizeof(probe->left));
    if (y == 14 && x <= 80 && 80 - x < count)
        memcpy(probe->right, rgbx + (80 - x) * 4, sizeof(probe->right));
    return wors_call(WORS_PRESENT_ROW, (uintptr_t)rgbx, x, y, count) == (intptr_t)count;
}

static void frame_ready(void *context, int success)
{
    struct probe *probe = context;
    const uint8_t expected_left[4] = {193, 82, 34, 0};
    const uint8_t expected_right[4] = {19, 51, 92, 0};
    const uint8_t after_input[4] = {51, 177, 83, 0};
    if (!success || memcmp(probe->right, expected_right, 4))
        return;
    if (!probe->initial_frame && !memcmp(probe->left, expected_left, 4)) {
        probe->initial_frame = TRUE;
        puts("WORS_NATIVE_BROWSER_FRAME_VERIFIED");
        fflush(stdout);
    }
    if (probe->initial_frame && probe->input_sent && !memcmp(probe->left, after_input, 4)) {
        probe->passed = TRUE;
        puts("WORS_NATIVE_BROWSER_INPUT_VERIFIED");
        fflush(stdout);
        g_main_loop_quit(probe->loop);
    }
}

static gboolean poll_input(gpointer context)
{
    struct probe *probe = context;
    _Alignas(16) struct wors_input input;
    while (wors_call(WORS_POLL_INPUT, (uintptr_t)&input, 0, 0, 0) == 1) {
        if (input.kind != WORS_KEY || input.first != 0x32 || !probe->initial_frame)
            continue;
        WPEEventType type = input.second ? WPE_EVENT_KEYBOARD_KEY_DOWN : WPE_EVENT_KEYBOARD_KEY_UP;
        WPEEvent *event = wpe_event_keyboard_new(type, probe->view, WPE_INPUT_SOURCE_KEYBOARD,
            (guint32)wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0), 0, 56, 'b');
        probe->input_sent = TRUE;
        wpe_view_event(probe->view, event);
        wpe_event_unref(event);
    }
    return G_SOURCE_CONTINUE;
}

static gboolean deadline(gpointer context)
{
    struct probe *probe = context;
    g_main_loop_quit(probe->loop);
    return G_SOURCE_REMOVE;
}

int main(void)
{
    puts("WORS_NATIVE_BROWSER_STARTING");
    fflush(stdout);
    g_autoptr(GError) error = NULL;
    g_autoptr(WebKitWebView) browser = wors_wpe_create_browser(&error);
    if (!browser) {
        fprintf(stderr, "WPE initialization failed: %s\n", error ? error->message : "unknown error");
        return 1;
    }
    puts("WORS_NATIVE_BROWSER_VIEW_READY");
    fflush(stdout);
    g_autoptr(GMainLoop) loop = g_main_loop_new(NULL, FALSE);
    struct probe probe = {.loop = loop, .view = webkit_web_view_get_wpe_view(browser)};
    if (!probe.view)
        return 2;
    wpe_view_resized(probe.view, 128, 96);
    wpe_view_set_visible(probe.view, TRUE);
    wpe_view_focus_in(probe.view);
    struct wors_wpe_display output = {
        .width = 128, .height = 96, .row = present_row, .context = &probe, .frame_ready = frame_ready,
    };
    gulong handler = wors_wpe_attach_display(browser, &output);
    if (!handler)
        return 3;
    guint input_source = g_timeout_add(10, poll_input, &probe);
    guint timeout = g_timeout_add_seconds(60, deadline, &probe);
    webkit_web_view_load_html(browser,
        "<!doctype html><body style='margin:0;background:#13335c'>"
        "<script>const box=document.createElement('div');"
        "box.style.cssText='width:64px;height:96px;background:#c15222';"
        "document.body.append(box);"
        "document.addEventListener('keydown',event=>{if(event.key==='b')box.style.background='#33b153';});"
        "</script>", NULL);
    puts("WORS_NATIVE_BROWSER_LOAD_REQUESTED");
    fflush(stdout);
    g_main_loop_run(loop);
    g_source_remove(input_source);
    if (probe.passed)
        g_source_remove(timeout);
    g_signal_handler_disconnect(probe.view, handler);
    return probe.passed ? 0 : 4;
}
