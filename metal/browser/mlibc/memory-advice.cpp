#include <errno.h>
#include <sys/mman.h>
#include "user-api.h"

extern "C" int madvise(void *address, size_t size, int advice) {
    if (advice < MADV_NORMAL || advice > MADV_DONTNEED) {
        errno = EINVAL;
        return -1;
    }
    auto result = wors_call(WORS_MEMORY_ADVICE, reinterpret_cast<uintptr_t>(address), size, advice == MADV_DONTNEED, 0);
    if (result < 0) {
        errno = -result;
        return -1;
    }
    return 0;
}
