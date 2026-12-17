#ifndef WORS_SHARED_MEMORY_H
#define WORS_SHARED_MEMORY_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Returns a close-on-exec descriptor, or -1 with errno set. */
int wors_shared_memory_create(size_t size);

#ifdef __cplusplus
}
#endif

#endif
