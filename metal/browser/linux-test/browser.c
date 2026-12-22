// Smallest WPE 2.54 browser that can stand in for cog in WOrS's engine probe.
#include <wpe/headless/wpe-headless.h>
#include <wpe/webkit.h>
#include <glib-unix.h>
#include <stdio.h>
#include <string.h>
#include <signal.h>
#include <spawn.h>
#include <wpe/WPEProcessManager.h>

// One operation is all the engine needs: start this program, with this one descriptor.
typedef struct { WPEProcessManager parent; } Starter;
typedef struct { WPEProcessManagerClass parent; } StarterClass;
G_DEFINE_TYPE(Starter, starter, WPE_TYPE_PROCESS_MANAGER)
extern char **environ;
static guint64 start(WPEProcessManager *m, WPEProcessLaunchOptions *o, GError **error)
{
    char path[512], id[32]; pid_t pid;
    const gboolean web = wpe_process_launch_options_get_process_type(o) == WPE_PROCESS_TYPE_WEB;
    snprintf(path, sizeof path, "%s/%s", g_getenv("MINI_LIBEXEC"), web ? "WPEWebProcess" : "WPENetworkProcess");
    snprintf(id, sizeof id, "%" G_GUINT64_FORMAT, wpe_process_launch_options_get_process_id(o));
    posix_spawn_file_actions_t actions; posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, wpe_process_launch_options_get_ipc_socket_fd(o), 3);
    char *argv[] = { path, id, "3", NULL };
    const int failed = posix_spawn(&pid, path, &actions, NULL, argv, environ);
    posix_spawn_file_actions_destroy(&actions);
    if (failed) { g_set_error_literal(error, WPE_PROCESS_MANAGER_ERROR, WPE_PROCESS_MANAGER_ERROR_LAUNCH_FAILED, g_strerror(failed)); return 0; }
    fprintf(stderr, "started %s\n", web ? "web process" : "network process");
    return (guint64)pid;
}
static void stop(WPEProcessManager *m, guint64 id) { kill((pid_t)id, SIGKILL); }
static void starter_class_init(StarterClass *c) { c->parent.launch = start; c->parent.terminate = stop; }
static void starter_init(Starter *s) { }

static int frames, shm, other;

static void save(WPEBuffer *buffer, const char *path)
{
    gsize size;
    const guint8 *p = g_bytes_get_data(wpe_buffer_shm_get_data(WPE_BUFFER_SHM(buffer)), &size);
    const int w = wpe_buffer_get_width(buffer), h = wpe_buffer_get_height(buffer), stride = wpe_buffer_shm_get_stride(WPE_BUFFER_SHM(buffer));
    FILE *f = fopen(path, "wb");
    if (!f) return;
    fprintf(f, "P6\n%d %d\n255\n", w, h);
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) { const guint8 *s = p + y * stride + x * 4; fputc(s[2], f); fputc(s[1], f); fputc(s[0], f); }
    fclose(f);
}
static void rendered(WPEView *view, WPEBuffer *buffer, gpointer data)
{
    static gint64 last;
    frames++;
    if (!WPE_IS_BUFFER_SHM(buffer)) { other++; return; }
    shm++;
    const char *path = g_getenv("MINI_FRAME");
    if (path && g_get_monotonic_time() - last > 500000) { save(buffer, path); last = g_get_monotonic_time(); }
}
static gboolean quit(gpointer loop) { g_main_loop_quit(loop); return G_SOURCE_CONTINUE; }
static void died(WebKitWebView *v, WebKitWebProcessTerminationReason reason, gpointer loop) { fprintf(stderr, "web process ended, reason %d\n", reason); g_main_loop_quit(loop); }

int main(int argc, char **argv)
{
    if (argc > 1 && !strcmp(argv[1], "--version")) { printf("mini (WPE WebKit %u.%u.%u)\n", webkit_get_major_version(), webkit_get_minor_version(), webkit_get_micro_version()); return 0; }
    GError *error = NULL;
    if (g_getenv("MINI_LIBEXEC")) wpe_process_manager_set_default(g_object_new(starter_get_type(), NULL));
    WPEDisplay *display = wpe_display_headless_new();
    if (!wpe_display_connect(display, &error)) { fprintf(stderr, "display: %s\n", error->message); return 1; }
    char *data = g_build_filename(g_get_user_data_dir(), "mini", NULL), *cache = g_build_filename(g_get_user_cache_dir(), "mini", NULL);
    WebKitNetworkSession *session = webkit_network_session_new(data, cache);
    WebKitSettings *settings = webkit_settings_new();
    webkit_settings_set_enable_write_console_messages_to_stdout(settings, TRUE);
    WebKitWebView *view = g_object_new(WEBKIT_TYPE_WEB_VIEW, "display", display, "network-session", session, "settings", settings, NULL);
    WPEView *wpe = webkit_web_view_get_wpe_view(view);
    WPEToplevel *top = wpe_view_get_toplevel(wpe);
    if (top) wpe_toplevel_resize(top, 1280, 800);
    wpe_view_map(wpe); wpe_view_focus_in(wpe);
    GMainLoop *loop = g_main_loop_new(NULL, FALSE);
    g_signal_connect(wpe, "buffer-rendered", G_CALLBACK(rendered), NULL);
    g_signal_connect(view, "web-process-terminated", G_CALLBACK(died), loop);
    g_unix_signal_add(SIGTERM, quit, loop);
    webkit_web_view_load_uri(view, argv[argc - 1]);
    g_main_loop_run(loop);
    fprintf(stderr, "frames %d, shared memory %d, other %d\n", frames, shm, other);
    g_object_unref(view); g_object_unref(session);
    return 0;
}
