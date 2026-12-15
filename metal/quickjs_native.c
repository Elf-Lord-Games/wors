/* Platform services used by the first freestanding QuickJS-NG image. */
#include <stdint.h>
#include <stdlib.h>
#include <sys/time.h>
#include <time.h>
#include "quickjs.h"

struct wors_runtime_hooks {
    JSMallocFunctions allocator;
    void *heap;
    uint64_t (*utc_millis)(void);
    uint64_t (*monotonic_millis)(void);
};

extern int wors_quickjs_eval(const JSMallocFunctions *, void *, const char *,
                             size_t, int32_t *, char *, size_t);

static const struct wors_runtime_hooks *host;
static int platform_errno;

int wors_quickjs_entry(const struct wors_runtime_hooks *hooks, const char *source,
                       size_t length, int32_t *result, char *message, size_t capacity)
{
    host = hooks;
    return wors_quickjs_eval(&hooks->allocator, hooks->heap, source, length,
                             result, message, capacity);
}

void *malloc(size_t size) { return host->allocator.js_malloc(host->heap, size); }
void *calloc(size_t count, size_t size) { return host->allocator.js_calloc(host->heap, count, size); }
void *realloc(void *ptr, size_t size) { return host->allocator.js_realloc(host->heap, ptr, size); }
void free(void *ptr) { host->allocator.js_free(host->heap, ptr); }
size_t malloc_usable_size(void *ptr) { return host->allocator.js_malloc_usable_size(ptr); }

int *__wrap___errno_location(void) { return &platform_errno; }
int *__wrap____errno_location(void) { return &platform_errno; }

int gettimeofday(struct timeval *restrict time, void *restrict timezone)
{
    (void)timezone;
    uint64_t ms = host->utc_millis();
    time->tv_sec = ms / 1000;
    time->tv_usec = (ms % 1000) * 1000;
    return 0;
}

int clock_gettime(clockid_t id, struct timespec *time)
{
    uint64_t ms = id == CLOCK_REALTIME ? host->utc_millis() : host->monotonic_millis();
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
