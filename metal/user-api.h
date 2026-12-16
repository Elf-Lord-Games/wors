#ifndef WORS_USER_API_H
#define WORS_USER_API_H

#include <stddef.h>
#include <stdint.h>

enum wors_call {
    WORS_WRITE_SERIAL = 1,
    WORS_MONOTONIC_MS = 2,
    WORS_READ_FILE = 3,
    WORS_PRESENT_ROW = 4,
    WORS_DISPLAY_SIZE = 5,
};

static inline intptr_t wors_call(enum wors_call number, uintptr_t first, uintptr_t second,
                                 uintptr_t third, uintptr_t fourth)
{
    register uintptr_t arg3 __asm__("r8") = third;
    register uintptr_t arg4 __asm__("r10") = fourth;
    intptr_t result;
    __asm__ volatile ("int $0x80"
                      : "=a"(result)
                      : "a"((uintptr_t)number), "D"(first), "S"(second), "r"(arg3), "r"(arg4)
                      : "memory");
    return result;
}

#endif
