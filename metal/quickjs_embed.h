#ifndef WORS_QUICKJS_EMBED_H
#define WORS_QUICKJS_EMBED_H

#include <stdint.h>
#include "quickjs.h"

struct wors_module {
    const char *name;
    const char *source;
    size_t length;
};

struct wors_modules {
    const struct wors_module *entries;
    size_t count;
};

struct wors_session;

int wors_quickjs_open(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length,
                      const struct wors_modules *modules, int (*setup)(JSContext *),
                      struct wors_session **result,
                      char *diagnostic, size_t diagnostic_size);
int wors_quickjs_call(struct wors_session *session, const char *export_name,
                      const int64_t *arguments, size_t count, int32_t *result, char *diagnostic,
                      size_t diagnostic_size);
int wors_quickjs_frame(struct wors_session *session, const uint8_t *bytes, size_t length,
                       int32_t *result, char *diagnostic, size_t diagnostic_size);
void wors_quickjs_close(struct wors_session *session);

int wors_quickjs_eval(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length,
                      const struct wors_modules *modules, int32_t *result,
                      char *diagnostic, size_t diagnostic_size);

#endif
