#include <glib.h>
#include <string.h>

static void *convert_text(void *argument) {
    const char latin1[] = { (char)0xe9, 0 };
    gsize written = 0;
    char *converted = g_convert(latin1, 1, "UTF-8", "ISO-8859-1", NULL, &written, NULL);
    gboolean valid = converted && written == 2 && strcmp(converted, "\xc3\xa9") == 0;
    g_free(converted);
    return valid ? argument : NULL;
}

static gboolean stop_loop(void *argument) {
    g_main_loop_quit(argument);
    return G_SOURCE_REMOVE;
}

int main(void) {
    char *file = NULL;
    gsize length = 0;
    if (!g_file_get_contents("/wors/os/kernel.js", &file, &length, NULL) || length < 1000)
        return 1;
    g_free(file);

    GThread *thread = g_thread_new("encoding", convert_text, &length);
    if (g_thread_join(thread) != &length)
        return 2;

    GMainContext *context = g_main_context_new();
    GMainLoop *loop = g_main_loop_new(context, FALSE);
    GSource *timeout = g_timeout_source_new(20);
    g_source_set_callback(timeout, stop_loop, loop, NULL);
    g_source_attach(timeout, context);
    g_main_loop_run(loop);
    g_source_unref(timeout);
    g_main_loop_unref(loop);
    g_main_context_unref(context);
    g_print("GLib guest passed\n");
    return 0;
}
