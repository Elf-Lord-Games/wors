/* What the kernel hands the QuickJS-NG image, and what the image hands back.
 * runtime-image.zig declares the same layouts as `Hooks` and `Api`. */
#ifndef WORS_RUNTIME_H
#define WORS_RUNTIME_H

#include <stddef.h>
#include <stdint.h>
#include "quickjs_embed.h"

struct file_entry {
    uint32_t cluster;
    uint32_t size;
    uint32_t directory;
};

struct wors_runtime_hooks {
    JSMallocFunctions allocator;
    void *heap;
    uint64_t (*utc_millis)(void);
    uint64_t (*monotonic_millis)(void);
    void *storage;
    int (*lookup)(void *, const char *, size_t, struct file_entry *);
    int (*read)(void *, const struct file_entry *, uint8_t *);
    int (*list)(void *, const struct file_entry *, int (*)(void *, const char *, size_t), void *);

    /* The network system: modules packed by metal/pack-js.py, its own heap. */
    const uint8_t *modules;
    size_t modules_size;
    JSMallocFunctions system_allocator;
    void *system_heap;
    size_t system_heap_size;
    uint64_t (*monotonic_micros)(void);
    void (*log)(const char *text, size_t length);
    size_t (*config)(char *out, size_t capacity);
    int (*net_mac)(uint8_t *mac);
    int (*net_send)(const uint8_t *frame, size_t length);
    size_t (*net_receive)(uint8_t *out, size_t capacity);
};

struct wors_runtime_api {
    int (*open)(const char *, size_t, const struct wors_modules *, struct wors_session **, char *, size_t);
    int (*call)(struct wors_session *, const char *, int64_t, int32_t *, char *, size_t);
    void (*close)(struct wors_session *);
    int (*start_system)(void);
    int64_t (*step)(void);
};

extern const struct wors_runtime_hooks *wors_host;

int wors_system_start(void);
int64_t wors_system_step(void);

#endif
