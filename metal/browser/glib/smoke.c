#include <glib.h>
#include <gio/gio.h>
#include <gio/gunixmounts.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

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

static gboolean verify_gio(void) {
    GList *mounts = g_unix_mount_entries_get(NULL);
    gboolean mounted = mounts && !mounts->next
        && strcmp(g_unix_mount_entry_get_mount_path(mounts->data), "/") == 0
        && strcmp(g_unix_mount_entry_get_fs_type(mounts->data), "vfat") == 0
        && g_unix_mount_entry_is_readonly(mounts->data);
    g_list_free_full(mounts, (GDestroyNotify)g_unix_mount_entry_free);
    if (!mounted)
        return FALSE;
    GFile *file = g_file_new_for_path("/wors/os/kernel.js");
    char *contents = NULL;
    gsize length = 0;
    gboolean read = g_file_load_contents(file, NULL, &contents, &length, NULL, NULL);
    g_free(contents);
    g_object_unref(file);
    return read && length > 1000;
}

static gboolean verify_socket(void) {
    int descriptors[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, descriptors))
        return FALSE;
    GError *error = NULL;
    GSocket *reader = g_socket_new_from_fd(descriptors[0], &error);
    if (!reader) {
        close(descriptors[0]);
        close(descriptors[1]);
        g_printerr("GSocket adoption failed: %s\n", error->message);
        g_error_free(error);
        return FALSE;
    }
    GSocket *writer = g_socket_new_from_fd(descriptors[1], &error);
    if (!writer) {
        g_object_unref(reader);
        close(descriptors[1]);
        g_printerr("GSocket adoption failed: %s\n", error->message);
        g_error_free(error);
        return FALSE;
    }
    g_socket_set_blocking(reader, FALSE);
    g_socket_set_blocking(writer, FALSE);
    GOutputVector outgoing[] = {{"web", 3}, {"kit", 3}};
    char first[3], second[3];
    GInputVector incoming[] = {{first, sizeof(first)}, {second, sizeof(second)}};
    gint flags = 0;
    gboolean passed = g_socket_get_family(reader) == G_SOCKET_FAMILY_UNIX &&
        g_socket_get_socket_type(reader) == G_SOCKET_TYPE_SEQPACKET &&
        g_socket_send_message(writer, NULL, outgoing, 2, NULL, 0, 0, NULL, &error) == 6 &&
        (g_socket_condition_check(reader, G_IO_IN) & G_IO_IN) &&
        g_socket_receive_message(reader, NULL, incoming, 2, NULL, NULL, &flags, NULL, &error) == 6 &&
        !memcmp(first, "web", sizeof(first)) && !memcmp(second, "kit", sizeof(second));
    if (error) {
        g_printerr("GSocket message failed: %s\n", error->message);
        g_error_free(error);
    }
    g_object_unref(writer);
    g_object_unref(reader);
    return passed;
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
    if (!verify_gio())
        return 3;
    if (!verify_socket())
        return 4;
    g_print("GLib guest passed\n");
    return 0;
}
