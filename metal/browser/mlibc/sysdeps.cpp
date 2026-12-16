#include <abi-bits/errno.h>
#include <fcntl.h>
#include <mlibc/all-sysdeps.hpp>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include "user-api.h"

namespace mlibc {

void Sysdeps<Exit>::operator()(int status) {
    wors_call(WORS_EXIT, status, 0, 0, 0);
    __builtin_trap();
}

int Sysdeps<Write>::operator()(int fd, const void *buffer, size_t size, ssize_t *written) {
    auto result = wors_call(WORS_WRITE_FD, fd, reinterpret_cast<uintptr_t>(buffer), size, 0);
    if (result < 0)
        return -result;
    *written = result;
    return 0;
}

void Sysdeps<LibcLog>::operator()(const char *message) {
    size_t remaining = strlen(message);
    while (remaining) {
        size_t chunk = remaining < 256 ? remaining : 256;
        auto written = wors_call(WORS_WRITE_SERIAL, reinterpret_cast<uintptr_t>(message), chunk, 0, 0);
        if (written <= 0)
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

int Sysdeps<Stat>::operator()(fsfd_target target, int fd, const char *path, int flags, struct stat *out) {
    struct wors_file_info info;
    intptr_t result;
    if (target == fsfd_target::fd) {
        result = wors_call(WORS_FILE_INFO, fd, 0, reinterpret_cast<uintptr_t>(&info), 0);
    } else {
        if (target == fsfd_target::fd_path && fd != AT_FDCWD && path[0] != '/')
            return ENOTSUP;
        if (flags & ~AT_SYMLINK_NOFOLLOW)
            return EINVAL;
        size_t length = strlen(path);
        if (!length)
            return ENOENT;
        result = wors_call(WORS_FILE_INFO, reinterpret_cast<uintptr_t>(path), length,
                reinterpret_cast<uintptr_t>(&info), 0);
    }
    if (result < 0)
        return -result;
    *out = {};
    out->st_size = info.size;
    out->st_mode = info.kind == WORS_CONSOLE ? S_IFCHR | 0666 :
        info.kind == WORS_DIRECTORY ? S_IFDIR | 0555 : S_IFREG | 0444;
    out->st_nlink = 1;
    out->st_blksize = 512;
    out->st_blocks = (info.size + 511) / 512;
    return 0;
}

int Sysdeps<Isatty>::operator()(int fd) {
    struct stat info;
    if (int error = sysdep<Stat>(fsfd_target::fd, fd, nullptr, 0, &info))
        return error;
    return S_ISCHR(info.st_mode) ? 0 : ENOTTY;
}

int Sysdeps<Seek>::operator()(int fd, off_t offset, int origin, off_t *out) {
    auto result = wors_call(WORS_SEEK_FD, fd, offset, origin, 0);
    if (result < 0)
        return -result;
    *out = result;
    return 0;
}

int Sysdeps<Close>::operator()(int fd) {
    return -wors_call(WORS_CLOSE_FD, fd, 0, 0, 0);
}

int Sysdeps<Read>::operator()(int fd, void *buffer, size_t size, ssize_t *out) {
    auto result = wors_call(WORS_READ_FD, fd, reinterpret_cast<uintptr_t>(buffer), size, 0);
    if (result < 0)
        return -result;
    *out = result;
    return 0;
}

int Sysdeps<Pread>::operator()(int fd, void *buffer, size_t size, off_t offset, ssize_t *out) {
    auto result = wors_call(WORS_PREAD_FD, fd, reinterpret_cast<uintptr_t>(buffer), size, offset);
    if (result < 0)
        return -result;
    *out = result;
    return 0;
}

int Sysdeps<Open>::operator()(const char *path, int flags, mode_t, int *fd) {
    if ((flags & O_ACCMODE) != O_RDONLY || (flags & (O_CREAT | O_TRUNC)))
        return EROFS;
    if (flags & O_DIRECTORY)
        return ENOTSUP;
    auto result = wors_call(WORS_OPEN_READ, reinterpret_cast<uintptr_t>(path), strlen(path), 0, 0);
    if (result < 0)
        return -result;
    *fd = result;
    return 0;
}

int Sysdeps<Openat>::operator()(int directory, const char *path, int flags, mode_t mode, int *fd) {
    if (path[0] != '/' && directory != AT_FDCWD)
        return ENOTSUP;
    return sysdep<Open>(path, flags, mode, fd);
}
int Sysdeps<FutexWake>::operator()(int *, bool) { return ENOSYS; }
int Sysdeps<FutexWait>::operator()(int *, int, const timespec *) { return ENOSYS; }
int Sysdeps<VmMap>::operator()(void *hint, size_t size, int protection, int flags, int fd, off_t offset, void **out) {
    if (flags != (MAP_PRIVATE | MAP_ANONYMOUS))
        return ENOTSUP;
    if (fd != -1 || offset)
        return EINVAL;
    auto result = wors_call(WORS_MAP_ANONYMOUS, reinterpret_cast<uintptr_t>(hint), size, protection, 0);
    if (result < 0)
        return -result;
    *out = reinterpret_cast<void *>(result);
    return 0;
}

int Sysdeps<VmUnmap>::operator()(void *address, size_t size) {
    return -wors_call(WORS_UNMAP, reinterpret_cast<uintptr_t>(address), size, 0, 0);
}

int Sysdeps<VmProtect>::operator()(void *address, size_t size, int protection) {
    return -wors_call(WORS_PROTECT, reinterpret_cast<uintptr_t>(address), size, protection, 0);
}

int Sysdeps<ClockGet>::operator()(int clock, time_t *seconds, long *nanoseconds) {
    if (clock != CLOCK_MONOTONIC)
        return EINVAL;
    auto milliseconds = wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0);
    *seconds = milliseconds / 1000;
    *nanoseconds = (milliseconds % 1000) * 1000000;
    return 0;
}

} // namespace mlibc
