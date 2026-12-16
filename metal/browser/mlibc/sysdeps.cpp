#include <abi-bits/errno.h>
#include <mlibc/all-sysdeps.hpp>
#include <string.h>
#include "user-api.h"

namespace mlibc {

void Sysdeps<Exit>::operator()(int status) {
    wors_call(WORS_EXIT, status, 0, 0, 0);
    __builtin_trap();
}

int Sysdeps<Write>::operator()(int fd, const void *buffer, size_t size, ssize_t *written) {
    if (fd != 1 && fd != 2)
        return EBADF;
    size_t chunk = size < 256 ? size : 256;
    auto result = wors_call(WORS_WRITE_SERIAL, reinterpret_cast<uintptr_t>(buffer), chunk, 0, 0);
    if (result < 0)
        return -result;
    *written = result;
    return 0;
}

void Sysdeps<LibcLog>::operator()(const char *message) {
    size_t remaining = strlen(message);
    while (remaining) {
        ssize_t written;
        if (sysdep<Write>(2, message, remaining, &written) || !written)
            return;
        remaining -= written;
        message += written;
    }
}

void Sysdeps<LibcPanic>::operator()() {
    sysdep<LibcLog>("mlibc panic\n");
    sysdep<Exit>(127);
    __builtin_trap();
}

int Sysdeps<TcbSet>::operator()(void *pointer) {
    return -wors_call(WORS_SET_THREAD_POINTER, reinterpret_cast<uintptr_t>(pointer), 0, 0, 0);
}

int Sysdeps<AnonAllocate>::operator()(size_t size, void **pointer) {
    auto result = wors_call(WORS_ALLOCATE, size, 0, 0, 0);
    if (result < 0)
        return -result;
    *pointer = reinterpret_cast<void *>(result);
    return 0;
}

int Sysdeps<AnonFree>::operator()(void *pointer, size_t) {
    return -wors_call(WORS_RELEASE, reinterpret_cast<uintptr_t>(pointer), 0, 0, 0);
}

int Sysdeps<Isatty>::operator()(int fd) {
    return fd == 1 || fd == 2 ? 0 : EBADF;
}

int Sysdeps<Seek>::operator()(int fd, off_t, int, off_t *) {
    return fd == 1 || fd == 2 ? ESPIPE : EBADF;
}

int Sysdeps<Close>::operator()(int) { return ENOSYS; }
int Sysdeps<Read>::operator()(int, void *, size_t, ssize_t *) { return ENOSYS; }
int Sysdeps<Open>::operator()(const char *, int, mode_t, int *) { return ENOSYS; }
int Sysdeps<FutexWake>::operator()(int *, bool) { return ENOSYS; }
int Sysdeps<FutexWait>::operator()(int *, int, const timespec *) { return ENOSYS; }
int Sysdeps<VmMap>::operator()(void *, size_t, int, int, int, off_t, void **) { return ENOSYS; }
int Sysdeps<VmUnmap>::operator()(void *, size_t) { return ENOSYS; }

int Sysdeps<ClockGet>::operator()(int clock, time_t *seconds, long *nanoseconds) {
    if (clock != CLOCK_MONOTONIC)
        return EINVAL;
    auto milliseconds = wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0);
    *seconds = milliseconds / 1000;
    *nanoseconds = (milliseconds % 1000) * 1000000;
    return 0;
}

} // namespace mlibc
