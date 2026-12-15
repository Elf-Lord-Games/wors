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

int wors_quickjs_eval(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length,
                      const struct wors_modules *modules, int32_t *result,
                      char *diagnostic, size_t diagnostic_size);

#endif
