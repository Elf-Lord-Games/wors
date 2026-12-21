/* Platform services used by the first freestanding QuickJS-NG image. */
#include <stdint.h>
#include <stdlib.h>
#include <sys/time.h>
#include <time.h>
#include "quickjs_embed.h"

struct file_entry {
    uint32_t cluster;
    uint32_t size;
    uint32_t directory;
};

struct wors_runtime_hooks {
    JSMallocFunctions allocator;
    void *heap;
    size_t heap_capacity;
    uint64_t (*utc_millis)(void);
    uint64_t (*monotonic_millis)(void);
    void *storage;
    int (*lookup)(void *, const char *, size_t, struct file_entry *);
    int (*read)(void *, const struct file_entry *, uint8_t *);
    int (*list)(void *, const struct file_entry *, int (*)(void *, const char *, size_t), void *);
    void (*log)(const char *, size_t);
    int (*net_mac)(uint8_t *);
    int (*net_send)(const uint8_t *, size_t);
    int (*net_counters)(uint64_t *, uint64_t *);
    uint64_t (*disk_sectors)(void);
    int (*disk_read)(uint64_t, size_t, uint8_t *);
    int (*disk_write)(uint64_t, const uint8_t *, size_t);
    int (*disk_flush)(void);
};

struct wors_runtime_api {
    int (*open)(const char *, size_t, const struct wors_modules *, struct wors_session **, char *, size_t);
    int (*call)(struct wors_session *, const char *, const int64_t *, size_t, int32_t *, char *, size_t);
    void (*close)(struct wors_session *);
    int (*frame)(struct wors_session *, const uint8_t *, size_t, int32_t *, char *, size_t);
};

static struct wors_runtime_hooks host;
static int platform_errno;

/* Resolve dot segments within the FAT volume's root. The volume has no symlinks. */
static size_t normalize_path(char *out, const char *path, size_t length)
{
    size_t used = 0;
    for (size_t start = 1; start < length;) {
        size_t end = start;
        while (end < length && path[end] != '/')
            ++end;
        size_t count = end - start;
        if (count == 2 && path[start] == '.' && path[start + 1] == '.') {
            while (used && out[--used] != '/')
                ;
        } else if (count && !(count == 1 && path[start] == '.')) {
            out[used++] = '/';
            memcpy(out + used, path + start, count);
            used += count;
        }
        start = end + 1;
    }
    if (!used)
        out[used++] = '/';
    return used;
}

struct listing {
    JSContext *context;
    JSValue array;
    uint32_t count;
};

static int add_name(void *opaque, const char *name, size_t length)
{
    struct listing *list = opaque;
    JSValue value = JS_NewStringLen(list->context, name, length);
    if (JS_IsException(value))
        return -1;
    return JS_DefinePropertyValueUint32(list->context, list->array,
                                        list->count++, value, JS_PROP_C_W_E);
}

static JSValue file_stat(JSContext *context, const struct file_entry *file)
{
    JSValue object = JS_NewObject(context);
    if (JS_IsException(object))
        return object;
    JSValue type = JS_NewString(context, file->directory ? "dir" : "file");
    if (JS_IsException(type) || JS_SetPropertyStr(context, object, "type", type) < 0 ||
        JS_SetPropertyStr(context, object, "size", JS_NewUint32(context, file->size)) < 0) {
        JS_FreeValue(context, object);
        return JS_EXCEPTION;
    }
    return object;
}

static JSValue read_file(JSContext *context, const struct file_entry *file)
{
    if (file->directory)
        return JS_NULL;
    JSValue length = JS_NewUint32(context, file->size);
    JSValue bytes = JS_NewTypedArray(context, 1, &length, JS_TYPED_ARRAY_UINT8);
    if (JS_IsException(bytes) || file->size == 0)
        return bytes;
    size_t size;
    uint8_t *data = JS_GetUint8Array(context, &size, bytes);
    if (data && host.read(host.storage, file, data) == 0)
        return bytes;
    JS_FreeValue(context, bytes);
    return data ? JS_NULL : JS_EXCEPTION;
}

static JSValue list_files(JSContext *context, const struct file_entry *file)
{
    if (!file->directory)
        return JS_NULL;
    struct listing list = {context, JS_NewArray(context), 0};
    if (JS_IsException(list.array))
        return list.array;
    int status = host.list(host.storage, file, add_name, &list);
    if (status == 0)
        return list.array;
    JS_FreeValue(context, list.array);
    return status == -2 ? JS_EXCEPTION : JS_NULL;
}

enum file_op { FILE_STAT, FILE_READ, FILE_LIST, FILE_REALPATH };

static JSValue files_call(JSContext *context, JSValueConst this_value,
                           int argc, JSValueConst *argv, int operation)
{
    if (!host.storage || !argc || !JS_IsString(argv[0]))
        return JS_NULL;
    size_t length;
    const char *path = JS_ToCStringLen(context, &length, argv[0]);
    if (!path)
        return JS_EXCEPTION;
    JSValue result = JS_NULL;
    if (length && path[0] == '/' && !memchr(path, 0, length)) {
        char *normalized = js_malloc(context, length);
        if (!normalized) {
            result = JS_EXCEPTION;
        } else {
            size_t size = normalize_path(normalized, path, length);
            struct file_entry file;
            if (host.lookup(host.storage, normalized, size, &file) == 0) {
                switch (operation) {
                case FILE_STAT: result = file_stat(context, &file); break;
                case FILE_READ: result = read_file(context, &file); break;
                case FILE_LIST: result = list_files(context, &file); break;
                case FILE_REALPATH: result = JS_NewStringLen(context, normalized, size); break;
                }
            }
            js_free(context, normalized);
        }
    }
    JS_FreeCString(context, path);
    return result;
}

static JSValue system_info(JSContext *context, JSValueConst this_value,
                            int argc, JSValueConst *argv)
{
    static const JSCFunctionListEntry info[] = {
        JS_PROP_STRING_DEF("hostname", "wors", JS_PROP_C_W_E),
        JS_PROP_STRING_DEF("arch", "x86_64", JS_PROP_C_W_E),
        JS_PROP_STRING_DEF("os", "WOrS", JS_PROP_C_W_E),
        JS_PROP_STRING_DEF("release", "experimental", JS_PROP_C_W_E),
    };
    JSValue object = JS_NewObject(context);
    if (JS_IsException(object))
        return object;
    if (JS_SetPropertyFunctionList(context, object, info, sizeof(info) / sizeof(info[0])) < 0) {
        JS_FreeValue(context, object);
        return JS_EXCEPTION;
    }
    return object;
}

static JSValue monotonic_millis(JSContext *context, JSValueConst this_value,
                                int argc, JSValueConst *argv)
{
    return JS_NewInt64(context, host.monotonic_millis());
}

static JSValue log_line(JSContext *context, JSValueConst this_value,
                        int argc, JSValueConst *argv)
{
    if (!argc)
        return JS_UNDEFINED;
    size_t length;
    const char *text = JS_ToCStringLen(context, &length, argv[0]);
    if (!text)
        return JS_EXCEPTION;
    host.log(text, length);
    JS_FreeCString(context, text);
    return JS_UNDEFINED;
}

static JSValue link_error(JSContext *context, int status, const char *message)
{
    JSValue error = JS_NewError(context);
    if (JS_IsException(error))
        return error;
    JSValue text = JS_NewString(context, message);
    if (JS_IsException(text) ||
        JS_SetPropertyStr(context, error, "message", text) < 0 ||
        JS_SetPropertyStr(context, error, "status", JS_NewInt32(context, status)) < 0) {
        JS_FreeValue(context, error);
        return JS_EXCEPTION;
    }
    return JS_Throw(context, error);
}

static JSValue link_mac(JSContext *context, JSValueConst this_value, int argc, JSValueConst *argv)
{
    uint8_t mac[6];
    if (!host.net_mac(mac))
        return link_error(context, 503, "no network card");
    return JS_NewUint8ArrayCopy(context, mac, sizeof mac);
}

static JSValue link_send(JSContext *context, JSValueConst this_value, int argc, JSValueConst *argv)
{
    if (!argc || JS_GetTypedArrayType(argv[0]) != JS_TYPED_ARRAY_UINT8)
        return link_error(context, 400, "expected a Uint8Array frame");
    size_t size;
    uint8_t *data = JS_GetUint8Array(context, &size, argv[0]);
    if (!data)
        return JS_EXCEPTION;
    switch (host.net_send(data, size)) {
    case 1: return JS_TRUE;
    case 0: return JS_FALSE;
    case -400: return link_error(context, 400, "invalid Ethernet frame length");
    default: return link_error(context, 503, "no network card");
    }
}

static JSValue link_counters(JSContext *context, JSValueConst this_value, int argc, JSValueConst *argv)
{
    uint64_t rx_dropped, tx_full;
    if (!host.net_counters(&rx_dropped, &tx_full))
        return link_error(context, 503, "no network card");
    JSValue counters = JS_NewObject(context);
    if (JS_IsException(counters))
        return counters;
    if (JS_SetPropertyStr(context, counters, "rxDropped", JS_NewFloat64(context, rx_dropped)) < 0 ||
        JS_SetPropertyStr(context, counters, "txFull", JS_NewFloat64(context, tx_full)) < 0) {
        JS_FreeValue(context, counters);
        return JS_EXCEPTION;
    }
    return counters;
}

static int setup_link(JSContext *context, JSValueConst platform)
{
    static const JSCFunctionListEntry methods[] = {
        JS_CFUNC_DEF("mac", 0, link_mac),
        JS_CFUNC_DEF("sendFrame", 1, link_send),
        JS_CFUNC_DEF("counters", 0, link_counters),
    };
    JSValue link = JS_NewObject(context);
    if (JS_IsException(link))
        return -1;
    if (JS_SetPropertyFunctionList(context, link, methods, sizeof(methods) / sizeof(methods[0])) < 0) {
        JS_FreeValue(context, link);
        return -1;
    }
    uint8_t mac[6];
    if (JS_SetPropertyStr(context, platform, "link", link) < 0)
        return -1;
    return JS_SetPropertyStr(context, platform, "hasNetwork", JS_NewBool(context, host.net_mac(mac)));
}

static const char *disk_message(int status)
{
    return status == 400 ? "sectors out of range" : status == 503 ? "no state disk" : "the state disk failed";
}

static JSValue disk_read(JSContext *context, JSValueConst this_value, int argc, JSValueConst *argv)
{
    static uint8_t sectors[128 * 512];
    uint64_t sector, count;
    if (argc < 2 || JS_ToIndex(context, &sector, argv[0]) || JS_ToIndex(context, &count, argv[1]))
        return JS_EXCEPTION;
    if (count < 1 || count > 128)
        return link_error(context, 400, "read 1 to 128 sectors at a time");
    int status = host.disk_read(sector, count, sectors);
    if (status)
        return link_error(context, status, disk_message(status));
    return JS_NewUint8ArrayCopy(context, sectors, count * 512);
}

static JSValue disk_write(JSContext *context, JSValueConst this_value, int argc, JSValueConst *argv)
{
    uint64_t sector;
    if (argc < 2 || JS_ToIndex(context, &sector, argv[0]))
        return JS_EXCEPTION;
    if (JS_GetTypedArrayType(argv[1]) != JS_TYPED_ARRAY_UINT8)
        return link_error(context, 400, "expected a Uint8Array of whole sectors");
    size_t size;
    uint8_t *data = JS_GetUint8Array(context, &size, argv[1]);
    if (!data)
        return JS_EXCEPTION;
    int status = host.disk_write(sector, data, size);
    return status ? link_error(context, status, disk_message(status)) : JS_UNDEFINED;
}

static JSValue disk_flush(JSContext *context, JSValueConst this_value, int argc, JSValueConst *argv)
{
    int status = host.disk_flush();
    return status ? link_error(context, status, disk_message(status)) : JS_UNDEFINED;
}

/* platform.disk, only when there is a state disk: metal/state/README.md. */
static int setup_disk(JSContext *context, JSValueConst platform)
{
    uint64_t sectors = host.disk_sectors();
    if (!sectors)
        return 0;
    static const JSCFunctionListEntry methods[] = {
        JS_CFUNC_DEF("read", 2, disk_read),
        JS_CFUNC_DEF("write", 2, disk_write),
        JS_CFUNC_DEF("flush", 0, disk_flush),
    };
    JSValue disk = JS_NewObject(context);
    if (JS_IsException(disk))
        return -1;
    if (JS_SetPropertyFunctionList(context, disk, methods, sizeof(methods) / sizeof(methods[0])) < 0 ||
        JS_SetPropertyStr(context, disk, "sectors", JS_NewFloat64(context, (double)sectors)) < 0) {
        JS_FreeValue(context, disk);
        return -1;
    }
    return JS_SetPropertyStr(context, platform, "disk", disk);
}

static int setup_platform(JSContext *context)
{
    JS_SetMemoryLimit(JS_GetRuntime(context), host.heap_capacity * 3 / 4);
    static const JSCFunctionListEntry methods[] = {
        JS_CFUNC_MAGIC_DEF("stat", 1, files_call, FILE_STAT),
        JS_CFUNC_MAGIC_DEF("readFile", 1, files_call, FILE_READ),
        JS_CFUNC_MAGIC_DEF("list", 1, files_call, FILE_LIST),
        JS_CFUNC_MAGIC_DEF("realpath", 1, files_call, FILE_REALPATH),
    };
    static const JSCFunctionListEntry services[] = {
        JS_CFUNC_DEF("system", 0, system_info),
        JS_CFUNC_DEF("log", 1, log_line),
        JS_CFUNC_DEF("monotonicMillis", 0, monotonic_millis),
    };
    JSValue global = JS_GetGlobalObject(context);
    JSValue platform = JS_NewObject(context);
    JSValue files = JS_NewObject(context);
    int status = -1;
    if (JS_IsException(platform) || JS_IsException(files))
        goto done;
    if (JS_SetPropertyFunctionList(context, files, methods, sizeof(methods) / sizeof(methods[0])) < 0 ||
        JS_SetPropertyFunctionList(context, platform, services, sizeof(services) / sizeof(services[0])) < 0 ||
        JS_SetPropertyStr(context, platform, "files", JS_DupValue(context, files)) < 0 ||
        setup_link(context, platform) < 0 || setup_disk(context, platform) < 0)
        goto done;
    status = JS_SetPropertyStr(context, global, "platform", JS_DupValue(context, platform));
done:
    JS_FreeValue(context, files);
    JS_FreeValue(context, platform);
    JS_FreeValue(context, global);
    return status;
}

static int open_session(const char *source, size_t length,
                        const struct wors_modules *modules, struct wors_session **session,
                        char *message, size_t capacity)
{
    return wors_quickjs_open(&host.allocator, host.heap, source, length, modules, setup_platform,
                             session, message, capacity);
}

const struct wors_runtime_api *wors_quickjs_entry(const struct wors_runtime_hooks *hooks)
{
    static const struct wors_runtime_api api = {open_session, wors_quickjs_call, wors_quickjs_close,
                                                wors_quickjs_frame};
    host = *hooks;
    return &api;
}

void *malloc(size_t size) { return host.allocator.js_malloc(host.heap, size); }
void *calloc(size_t count, size_t size) { return host.allocator.js_calloc(host.heap, count, size); }
void *realloc(void *ptr, size_t size) { return host.allocator.js_realloc(host.heap, ptr, size); }
void free(void *ptr) { host.allocator.js_free(host.heap, ptr); }
size_t malloc_usable_size(void *ptr) { return host.allocator.js_malloc_usable_size(ptr); }

int *__wrap___errno_location(void) { return &platform_errno; }
int *__wrap____errno_location(void) { return &platform_errno; }

int gettimeofday(struct timeval *restrict time, void *restrict timezone)
{
    (void)timezone;
    uint64_t ms = host.utc_millis();
    time->tv_sec = ms / 1000;
    time->tv_usec = (ms % 1000) * 1000;
    return 0;
}

int clock_gettime(clockid_t id, struct timespec *time)
{
    uint64_t ms = id == CLOCK_REALTIME ? host.utc_millis() : host.monotonic_millis();
    time->tv_sec = ms / 1000;
    time->tv_nsec = (ms % 1000) * 1000000;
    return 0;
}

struct tm *localtime_r(const time_t *restrict timestamp, struct tm *restrict result)
{
    // The QEMU target is configured in UTC and carries no timezone database yet.
    return gmtime_r(timestamp, result);
}

_Noreturn void abort(void) { __builtin_trap(); }
