#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <mlibc/all-sysdeps.hpp>
#include <mlibc/tcb.hpp>
#include <mlibc/thread.hpp>
#include <poll.h>
#include <pthread_np.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/utsname.h>
#include <unistd.h>
#include <wors/thread.h>
#include <wors/process.h>
#include <wors/shared.h>
#include "user-api.h"

namespace mlibc {

// All native guest programs currently run as the standalone desktop user.
static constexpr uid_t desktop_uid = 1000;
static constexpr gid_t desktop_gid = 1000;

extern "C" void __wors_start_thread();

struct ThreadBootstrap {
    void *entry;
    void *argument;
    uintptr_t owned_base;
    size_t owned_length;
};

extern "C" [[noreturn]] void __wors_enter_thread(void *entry, void *argument) {
    auto tcb = get_current_tcb();
    while (!__atomic_load_n(&tcb->tid, __ATOMIC_ACQUIRE))
        sysdep<FutexWait>(&tcb->tid, 0, nullptr);
    __atomic_fetch_or(&tcb->cancelBits, tcbCancelEnableBit, __ATOMIC_RELAXED);
    tcb->invokeThreadFunc(entry, argument);
    thread_exit(tcb->returnValue);
}

void Sysdeps<Exit>::operator()(int status) {
    wors_call(WORS_EXIT, status, 0, 0, 0);
    __builtin_trap();
}

int Sysdeps<Write>::operator()(int fd, const void *buffer, size_t size, ssize_t *written) {
    intptr_t result;
    do {
        result = wors_call(WORS_WRITE_FD, fd, reinterpret_cast<uintptr_t>(buffer), size, 0);
    } while (result == -EINPROGRESS);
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
    auto tcb = static_cast<Tcb *>(pointer);
    tcb->tid = sysdep<GetTid>();
    auto result = wors_call(WORS_SET_THREAD_POINTER, reinterpret_cast<uintptr_t>(pointer), 0, 0, 0);
    if (result < 0)
        return -result;
    if (tcb->tid == 1 && (!tcb->stackAddr || !tcb->stackSize)) {
        int error = sysdep<GetCurrentStackInfo>(&tcb->stackAddr, &tcb->stackSize);
        if (error)
            return error;
        tcb->guardSize = 4096;
    }
    return 0;
}

pid_t Sysdeps<GetTid>::operator()() {
    return wors_call(WORS_GET_TID, 0, 0, 0, 0);
}

pid_t Sysdeps<GetPid>::operator()() {
    return wors_call(WORS_GET_PID, 0, 0, 0, 0);
}

uid_t Sysdeps<GetUid>::operator()() { return desktop_uid; }
uid_t Sysdeps<GetEuid>::operator()() { return desktop_uid; }
gid_t Sysdeps<GetGid>::operator()() { return desktop_gid; }
gid_t Sysdeps<GetEgid>::operator()() { return desktop_gid; }

int Sysdeps<GetGroups>::operator()(size_t, gid_t *, int *count) {
    *count = 0;
    return 0;
}

int Sysdeps<Uname>::operator()(struct utsname *name) {
    if (!name)
        return EFAULT;
    *name = {};
    strcpy(name->sysname, "WOrS");
    strcpy(name->nodename, "wors");
    strcpy(name->release, "experimental");
    strcpy(name->version, "standalone");
    strcpy(name->machine, "x86_64");
    return 0;
}

int Sysdeps<GetEntropy>::operator()(void *buffer, size_t length) {
    auto result = wors_call(WORS_GET_ENTROPY, reinterpret_cast<uintptr_t>(buffer), length, 0, 0);
    return result < 0 ? -result : 0;
}

int Sysdeps<GetCurrentStackInfo>::operator()(void **base, size_t *size) {
    auto tcb = get_current_tcb();
    if (tcb->stackAddr && tcb->stackSize) {
        *base = tcb->stackAddr;
        *size = tcb->stackSize;
        return 0;
    }
    uintptr_t bounds[2];
    auto result = wors_call(WORS_GET_MAIN_STACK, reinterpret_cast<uintptr_t>(bounds), 0, 0, 0);
    if (result < 0)
        return -result;
    *base = reinterpret_cast<void *>(bounds[0]);
    *size = bounds[1];
    return 0;
}

int Sysdeps<Sysconf>::operator()(int number, long *value) {
    if (number == _SC_NPROCESSORS_CONF || number == _SC_NPROCESSORS_ONLN) {
        *value = 1;
        return 0;
    }
    if (number != _SC_PHYS_PAGES && number != _SC_AVPHYS_PAGES)
        return EINVAL;
    auto result = wors_call(WORS_MEMORY_PAGES, number == _SC_AVPHYS_PAGES, 0, 0, 0);
    if (result < 0)
        return -result;
    *value = result;
    return 0;
}

void Sysdeps<ThreadExit>::operator()() {
    wors_call(WORS_EXIT_THREAD, 0, 0, 0, 0);
    __builtin_trap();
}

int Sysdeps<PrepareStack>::operator()(void **stack, void *entry, void *argument, void *,
        size_t *size, size_t *guard, void **stack_base) {
    constexpr size_t page = 4096;
    if (!*size)
        *size = 512 * 1024;
    void *base = *stack;
    size_t owned_length = 0;
    if (base) {
        *guard = 0;
    } else {
        if (*size > SIZE_MAX - (page - 1) || *guard > SIZE_MAX - (page - 1))
            return EINVAL;
        *size = (*size + page - 1) & ~(page - 1);
        *guard = (*guard + page - 1) & ~(page - 1);
        if (*size > SIZE_MAX - *guard)
            return EINVAL;
        owned_length = *size + *guard;
        int error = sysdep<VmMap>(nullptr, owned_length, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0, &base);
        if (error)
            return error;
        error = sysdep<VmProtect>(static_cast<char *>(base) + *guard, *size, PROT_READ | PROT_WRITE);
        if (error) {
            sysdep<VmUnmap>(base, owned_length);
            return error;
        }
    }
    auto top = (reinterpret_cast<uintptr_t>(base) + *guard + *size) & ~uintptr_t{15};
    auto record = reinterpret_cast<ThreadBootstrap *>(top) - 1;
    *record = {entry, argument, reinterpret_cast<uintptr_t>(base), owned_length};
    *stack_base = static_cast<char *>(base) + *guard;
    *stack = record;
    return 0;
}

int Sysdeps<Clone>::operator()(void *tcb, pid_t *tid, void *stack) {
    auto record = static_cast<ThreadBootstrap *>(stack);
    auto result = wors_call(WORS_CREATE_THREAD, reinterpret_cast<uintptr_t>(__wors_start_thread),
            reinterpret_cast<uintptr_t>(stack), reinterpret_cast<uintptr_t>(tcb),
            reinterpret_cast<uintptr_t>(&record->owned_base));
    if (result < 0) {
        if (record->owned_length)
            sysdep<VmUnmap>(reinterpret_cast<void *>(record->owned_base), record->owned_length);
        return -result;
    }
    *tid = result;
    return 0;
}

int Sysdeps<AnonAllocate>::operator()(size_t size, void **pointer) {
    auto result = wors_call(WORS_MAP_ANONYMOUS, 0, size, PROT_READ | PROT_WRITE, WORS_MAP_NORESERVE);
    if (result < 0)
        return -result;
    *pointer = reinterpret_cast<void *>(result);
    return 0;
}

int Sysdeps<AnonFree>::operator()(void *pointer, size_t size) {
    return -wors_call(WORS_UNMAP, reinterpret_cast<uintptr_t>(pointer), size, 0, 0);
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
    out->st_uid = desktop_uid;
    out->st_gid = desktop_gid;
    switch (info.kind) {
    case WORS_CONSOLE: out->st_mode = S_IFCHR | 0666; break;
    case WORS_ENTROPY_DEVICE: out->st_mode = S_IFCHR | 0444; break;
    case WORS_DIRECTORY: out->st_mode = S_IFDIR | 0555; break;
    case WORS_FIFO: out->st_mode = S_IFIFO | 0600; break;
    case WORS_SOCKET: out->st_mode = S_IFSOCK | 0600; break;
    case WORS_SHARED_MEMORY: out->st_mode = S_IFREG | 0666; break;
    default: out->st_mode = S_IFREG | 0444; break;
    }
    out->st_nlink = 1;
    out->st_blksize = 512;
    out->st_blocks = (info.size + 511) / 512;
    return 0;
}

int Sysdeps<Isatty>::operator()(int fd) {
    struct wors_file_info info;
    auto result = wors_call(WORS_FILE_INFO, fd, 0, reinterpret_cast<uintptr_t>(&info), 0);
    if (result < 0)
        return -result;
    return info.kind == WORS_CONSOLE ? 0 : ENOTTY;
}

int Sysdeps<Access>::operator()(const char *path, int mode) {
    if (mode & ~(R_OK | W_OK | X_OK))
        return EINVAL;
    struct stat info;
    int error = sysdep<Stat>(fsfd_target::path, -1, path, 0, &info);
    if (error)
        return error;
    if (((mode & R_OK) && !(info.st_mode & S_IRUSR)) ||
            ((mode & W_OK) && !(info.st_mode & S_IWUSR)) ||
            ((mode & X_OK) && !(info.st_mode & S_IXUSR)))
        return EACCES;
    return 0;
}

int Sysdeps<Readlink>::operator()(const char *path, void *, size_t, ssize_t *) {
    // The native FAT filesystem has no symbolic links. Preserve lookup errors
    // for missing paths and report EINVAL for existing regular files or directories.
    struct stat info;
    int error = sysdep<Stat>(fsfd_target::path, -1, path, AT_SYMLINK_NOFOLLOW, &info);
    return error ? error : EINVAL;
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

int Sysdeps<Dup>::operator()(int fd, int flags, int *out) {
    if (flags & ~O_CLOEXEC)
        return EINVAL;
    auto result = wors_call(WORS_DUP_FD, fd, UINTPTR_MAX, (flags & O_CLOEXEC) != 0, 0);
    if (result < 0)
        return -result;
    *out = result;
    return 0;
}

int Sysdeps<Dup2>::operator()(int fd, int flags, int target) {
    if (target < 0)
        return EBADF;
    if (flags & ~O_CLOEXEC)
        return EINVAL;
    auto result = wors_call(WORS_DUP_FD, fd, target, (flags & O_CLOEXEC) != 0, 0);
    return result < 0 ? -result : 0;
}

int Sysdeps<Fcntl>::operator()(int fd, int request, va_list args, int *out) {
    intptr_t result;
    switch (request) {
    case F_GETFD:
        result = wors_call(WORS_FD_CONTROL, fd, WORS_FD_GET_CLOEXEC, 0, 0);
        if (result > 0)
            result = FD_CLOEXEC;
        break;
    case F_SETFD: {
        int flags = va_arg(args, int);
        if (flags & ~FD_CLOEXEC)
            return EINVAL;
        result = wors_call(WORS_FD_CONTROL, fd, WORS_FD_SET_CLOEXEC, flags != 0, 0);
        break;
    }
    case F_GETFL:
        result = wors_call(WORS_FD_CONTROL, fd, WORS_FD_GET_STATUS, 0, 0);
        if (result >= 0)
            result = ((result & WORS_FD_READWRITE) ? O_RDWR : (result & WORS_FD_WRITABLE) ? O_WRONLY : O_RDONLY) |
                ((result & WORS_FD_NONBLOCK) ? O_NONBLOCK : 0);
        break;
    case F_SETFL: {
        int flags = va_arg(args, int);
        if (flags & ~(O_ACCMODE | O_NONBLOCK))
            return ENOTSUP;
        result = wors_call(WORS_FD_CONTROL, fd, WORS_FD_SET_STATUS,
                (flags & O_NONBLOCK) ? WORS_FD_NONBLOCK : 0, 0);
        break;
    }
    case F_DUPFD:
    case F_DUPFD_CLOEXEC: {
        int minimum = va_arg(args, int);
        if (minimum < 0)
            return EINVAL;
        result = wors_call(WORS_DUP_FD, fd, UINTPTR_MAX, request == F_DUPFD_CLOEXEC, minimum);
        break;
    }
    default:
        return ENOTSUP;
    }
    if (result < 0)
        return -result;
    *out = result;
    return 0;
}

int Sysdeps<Read>::operator()(int fd, void *buffer, size_t size, ssize_t *out) {
    intptr_t result;
    do {
        result = wors_call(WORS_READ_FD, fd, reinterpret_cast<uintptr_t>(buffer), size, 0);
    } while (result == -EINPROGRESS);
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
    int native_flags = ((flags & O_CLOEXEC) ? WORS_FD_CLOEXEC : 0) |
        ((flags & O_NONBLOCK) ? WORS_FD_NONBLOCK : 0) |
        ((flags & O_DIRECTORY) ? WORS_FD_DIRECTORY : 0);
    auto result = wors_call(WORS_OPEN_READ, reinterpret_cast<uintptr_t>(path), strlen(path), native_flags, 0);
    if (result < 0)
        return -result;
    *fd = result;
    return 0;
}

int Sysdeps<OpenDir>::operator()(const char *path, int *fd) {
    return sysdep<Open>(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0, fd);
}

int Sysdeps<ReadEntries>::operator()(int fd, void *buffer, size_t size, size_t *bytes_read) {
    constexpr size_t alignment = alignof(struct dirent);
    constexpr size_t header_size = offsetof(struct dirent, d_name);
    size_t aligned_size = size & ~(alignment - 1);
    if (aligned_size <= header_size)
        return EINVAL;
    size_t name_capacity = aligned_size - header_size - 1;
    constexpr size_t max_name = sizeof(dirent::d_name) - 1;
    if (name_capacity > max_name)
        name_capacity = max_name;
    struct Record { uint64_t inode, position; uint32_t kind, length; char name[256]; };
    Record record;
    auto result = wors_call(WORS_DIRECTORY_NEXT, fd, reinterpret_cast<uintptr_t>(&record), name_capacity, 0);
    if (result < 0)
        return -result;
    if (result == 0) {
        *bytes_read = 0;
        return 0;
    }
    size_t length = (header_size + record.length + 1 + alignment - 1) & ~(alignment - 1);
    struct dirent entry = {};
    entry.d_ino = record.inode;
    entry.d_off = record.position;
    entry.d_reclen = length;
    entry.d_type = record.kind;
    memcpy(entry.d_name, record.name, record.length + 1);
    memcpy(buffer, &entry, length);
    *bytes_read = length;
    return 0;
}

int Sysdeps<Openat>::operator()(int directory, const char *path, int flags, mode_t mode, int *fd) {
    if (path[0] != '/' && directory != AT_FDCWD)
        return ENOTSUP;
    return sysdep<Open>(path, flags, mode, fd);
}
int Sysdeps<FutexWake>::operator()(int *address, bool all) {
    return -wors_call(WORS_WAKE_WORD, reinterpret_cast<uintptr_t>(address), all, 0, 0);
}

static int relativeMilliseconds(const timespec *timeout, uintptr_t *milliseconds) {
    *milliseconds = 0;
    if (!timeout)
        return 0;
    if (timeout->tv_sec < 0 || timeout->tv_nsec < 0 || timeout->tv_nsec >= 1000000000)
        return EINVAL;
    uintptr_t subsecond = (timeout->tv_nsec + 999999) / 1000000;
    auto seconds = static_cast<uintptr_t>(timeout->tv_sec);
    *milliseconds = seconds > (UINTPTR_MAX - subsecond) / 1000 ? UINTPTR_MAX : seconds * 1000 + subsecond;
    return 0;
}

int Sysdeps<FutexWait>::operator()(int *address, int expected, const timespec *timeout) {
    uintptr_t milliseconds;
    if (int error = relativeMilliseconds(timeout, &milliseconds))
        return error;
    return -wors_call(WORS_WAIT_WORD, reinterpret_cast<uintptr_t>(address), expected, milliseconds, timeout != nullptr);
}

int Sysdeps<Pipe>::operator()(int *fds, int flags) {
    if (flags & ~(O_CLOEXEC | O_NONBLOCK))
        return EINVAL;
    int native_flags = ((flags & O_CLOEXEC) ? WORS_FD_CLOEXEC : 0) |
        ((flags & O_NONBLOCK) ? WORS_FD_NONBLOCK : 0);
    return -wors_call(WORS_PIPE, reinterpret_cast<uintptr_t>(fds), native_flags, 0, 0);
}

static int waitForDescriptors(pollfd *fds, nfds_t count, uintptr_t timeout, bool timed, int *events) {
    auto start = static_cast<uintptr_t>(wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0));
    for (;;) {
        auto now = static_cast<uintptr_t>(wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0));
        auto elapsed = now - start;
        auto remaining = elapsed < timeout ? timeout - elapsed : 0;
        auto result = wors_call(WORS_POLL, reinterpret_cast<uintptr_t>(fds), count, remaining, timed);
        if (result == -EINPROGRESS)
            continue;
        if (result < 0)
            return -result;
        *events = result;
        return 0;
    }
}

int Sysdeps<Poll>::operator()(pollfd *fds, nfds_t count, int timeout, int *events) {
    return waitForDescriptors(fds, count, timeout < 0 ? 0 : timeout, timeout >= 0, events);
}

int Sysdeps<Sleep>::operator()(time_t *seconds, long *nanoseconds) {
    const timespec duration = {*seconds, *nanoseconds};
    uintptr_t milliseconds;
    if (int error = relativeMilliseconds(&duration, &milliseconds))
        return error;
    int events;
    return waitForDescriptors(nullptr, 0, milliseconds, true, &events);
}

int Sysdeps<Ppoll>::operator()(pollfd *fds, nfds_t count, const timespec *timeout, const sigset_t *mask, int *events) {
    if (mask)
        return ENOTSUP;
    uintptr_t milliseconds;
    if (int error = relativeMilliseconds(timeout, &milliseconds))
        return error;
    return waitForDescriptors(fds, count, milliseconds, timeout != nullptr, events);
}
int Sysdeps<VmMap>::operator()(void *hint, size_t size, int protection, int flags, int fd, off_t offset, void **out) {
    intptr_t result;
    if ((flags & ~MAP_NORESERVE) == (MAP_PRIVATE | MAP_ANONYMOUS)) {
        if (fd != -1 || offset)
            return EINVAL;
        result = wors_call(WORS_MAP_ANONYMOUS, reinterpret_cast<uintptr_t>(hint), size, protection,
                flags & MAP_NORESERVE ? WORS_MAP_NORESERVE : 0);
    } else if (flags == MAP_SHARED) {
        if (fd < 0 || offset < 0)
            return EINVAL;
        struct Mapping { uintptr_t hint; size_t length; size_t protection; size_t offset; };
        Mapping mapping = {reinterpret_cast<uintptr_t>(hint), size, static_cast<size_t>(protection), static_cast<size_t>(offset)};
        result = wors_call(WORS_MAP_SHARED_MEMORY, fd, reinterpret_cast<uintptr_t>(&mapping), 0, 0);
    } else {
        return ENOTSUP;
    }
    if (result < 0)
        return -result;
    *out = reinterpret_cast<void *>(result);
    return 0;
}

int Sysdeps<Ftruncate>::operator()(int fd, size_t size) {
    return -wors_call(WORS_SHARED_MEMORY_SIZE, fd, size, 0, 0);
}

int Sysdeps<Mlock>::operator()(const void *address, size_t size) {
    return -wors_call(WORS_RESIDENT_RANGE, reinterpret_cast<uintptr_t>(address), size, 0, 0);
}

int Sysdeps<Munlock>::operator()(const void *address, size_t size) {
    return -wors_call(WORS_RESIDENT_RANGE, reinterpret_cast<uintptr_t>(address), size, 0, 0);
}

int Sysdeps<VmUnmap>::operator()(void *address, size_t size) {
    return -wors_call(WORS_UNMAP, reinterpret_cast<uintptr_t>(address), size, 0, 0);
}

int Sysdeps<VmProtect>::operator()(void *address, size_t size, int protection) {
    return -wors_call(WORS_PROTECT, reinterpret_cast<uintptr_t>(address), size, protection, 0);
}

int Sysdeps<PosixMadvise>::operator()(void *address, size_t size, int advice) {
    if (advice < POSIX_MADV_NORMAL || advice > POSIX_MADV_DONTNEED)
        return EINVAL;
    return -wors_call(WORS_MEMORY_ADVICE, reinterpret_cast<uintptr_t>(address), size, 0, 0);
}

int Sysdeps<ClockGet>::operator()(int clock, time_t *seconds, long *nanoseconds) {
    intptr_t milliseconds;
    if (clock == CLOCK_MONOTONIC)
        milliseconds = wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0);
    else if (clock == CLOCK_REALTIME)
        milliseconds = wors_call(WORS_REALTIME_MS, 0, 0, 0, 0);
    else
        return EINVAL;
    if (milliseconds < 0)
        return -milliseconds;
    *seconds = milliseconds / 1000;
    *nanoseconds = (milliseconds % 1000) * 1000000;
    return 0;
}

int Sysdeps<Socketpair>::operator()(int domain, int type_and_flags, int protocol, int *fds) {
    if (domain != AF_UNIX)
        return EAFNOSUPPORT;
    if (protocol || (type_and_flags & ~(SOCK_CLOEXEC | SOCK_NONBLOCK)) != SOCK_SEQPACKET)
        return EPROTONOSUPPORT;
    int flags = ((type_and_flags & SOCK_NONBLOCK) ? WORS_FD_NONBLOCK : 0) |
        ((type_and_flags & SOCK_CLOEXEC) ? WORS_FD_CLOEXEC : 0);
    auto result = wors_call(WORS_SOCKETPAIR, reinterpret_cast<uintptr_t>(fds), flags, 0, 0);
    return result < 0 ? -result : 0;
}

int Sysdeps<GetSockopt>::operator()(int fd, int layer, int option, void *buffer, socklen_t *size) {
    auto status = wors_call(WORS_SOCKET_STATUS, fd, 0, 0, 0);
    if (status < 0)
        return -status;
    if (layer != SOL_SOCKET)
        return ENOPROTOOPT;
    int value;
    switch (option) {
    case SO_TYPE: value = SOCK_SEQPACKET; break;
    case SO_DOMAIN: value = AF_UNIX; break;
    case SO_SNDBUF:
    case SO_RCVBUF: value = 4 * 4096; break;
    case SO_PROTOCOL:
    case SO_ERROR:
    case SO_KEEPALIVE:
    case SO_ACCEPTCONN: value = 0; break;
    default: return ENOPROTOOPT;
    }
    size_t count = *size < sizeof(value) ? *size : sizeof(value);
    if (count)
        memcpy(buffer, &value, count);
    *size = count;
    return 0;
}

static int socket_name(int fd, struct sockaddr *address, socklen_t capacity, socklen_t *length, bool peer) {
    auto status = wors_call(WORS_SOCKET_STATUS, fd, 0, 0, 0);
    if (status < 0)
        return -status;
    if (peer && !status)
        return ENOTCONN;
    struct sockaddr_un local = {};
    local.sun_family = AF_UNIX;
    *length = offsetof(struct sockaddr_un, sun_path);
    size_t count = capacity < *length ? capacity : *length;
    if (count)
        memcpy(address, &local, count);
    return 0;
}

int Sysdeps<Sockname>::operator()(int fd, struct sockaddr *address, socklen_t capacity, socklen_t *length) {
    return socket_name(fd, address, capacity, length, false);
}

int Sysdeps<Peername>::operator()(int fd, struct sockaddr *address, socklen_t capacity, socklen_t *length) {
    return socket_name(fd, address, capacity, length, true);
}

static int socket_transfer(enum wors_call operation, int fd, const void *data, size_t size, int flags,
        ssize_t *length, size_t *full_length = nullptr, int *fds = nullptr, size_t *fd_count = nullptr,
        bool *control_truncated = nullptr) {
    struct Message {
        uintptr_t data;
        size_t length;
        size_t full_length;
        size_t nonblocking;
        uintptr_t fds;
        size_t fd_count;
        size_t truncated;
        size_t close_on_exec;
    };
    Message message = {reinterpret_cast<uintptr_t>(data), size, 0, !!(flags & MSG_DONTWAIT),
        reinterpret_cast<uintptr_t>(fds), fd_count ? *fd_count : 0, 0, !!(flags & MSG_CMSG_CLOEXEC)};
    intptr_t result;
    do {
        result = wors_call(operation, fd, reinterpret_cast<uintptr_t>(&message), 0, 0);
    } while (result == -EINPROGRESS);
    if (result < 0)
        return -result;
    *length = result;
    if (full_length)
        *full_length = message.full_length;
    if (fd_count)
        *fd_count = message.fd_count;
    if (control_truncated)
        *control_truncated = message.truncated != 0;
    return 0;
}

int Sysdeps<MsgSend>::operator()(int fd, const struct msghdr *header, int flags, ssize_t *length) {
    if (flags & ~(MSG_NOSIGNAL | MSG_DONTWAIT))
        return ENOTSUP;
    if (header->msg_name || header->msg_namelen)
        return EISCONN;
    if (header->msg_iovlen < 0 || header->msg_iovlen > 1024)
        return EINVAL;
    int attachments[32];
    size_t attachment_count = 0;
    if (header->msg_controllen && !header->msg_control)
        return EINVAL;
    if (header->msg_controllen && !CMSG_FIRSTHDR(header))
        return EINVAL;
    for (auto control = CMSG_FIRSTHDR(header); control; control = CMSG_NXTHDR(header, control)) {
        size_t remaining = static_cast<const char *>(header->msg_control) + header->msg_controllen -
            reinterpret_cast<const char *>(control);
        if (control->cmsg_len < CMSG_LEN(0) || control->cmsg_len > remaining)
            return EINVAL;
        if (control->cmsg_level != SOL_SOCKET || control->cmsg_type != SCM_RIGHTS)
            return ENOTSUP;
        size_t bytes = control->cmsg_len - CMSG_LEN(0);
        if (bytes % sizeof(int))
            return EINVAL;
        size_t count = bytes / sizeof(int);
        if (count > sizeof(attachments) / sizeof(int) - attachment_count)
            return EMSGSIZE;
        memcpy(attachments + attachment_count, CMSG_DATA(control), bytes);
        attachment_count += count;
    }
    unsigned char packet[4096];
    size_t used = 0;
    for (int i = 0; i < header->msg_iovlen; ++i) {
        const auto &part = header->msg_iov[i];
        if (part.iov_len > sizeof(packet) - used)
            return EMSGSIZE;
        if (part.iov_len)
            memcpy(packet + used, part.iov_base, part.iov_len);
        used += part.iov_len;
    }
    return socket_transfer(WORS_SOCKET_SEND, fd, packet, used, flags, length, nullptr, attachments, &attachment_count);
}

int Sysdeps<MsgRecv>::operator()(int fd, struct msghdr *header, int flags, ssize_t *length) {
    if (flags & ~(MSG_NOSIGNAL | MSG_DONTWAIT | MSG_TRUNC | MSG_CMSG_CLOEXEC))
        return ENOTSUP;
    if (header->msg_iovlen < 0 || header->msg_iovlen > 1024)
        return EINVAL;
    unsigned char packet[4096];
    size_t capacity = 0;
    for (int i = 0; i < header->msg_iovlen && capacity < sizeof(packet); ++i) {
        size_t size = header->msg_iov[i].iov_len;
        capacity += size < sizeof(packet) - capacity ? size : sizeof(packet) - capacity;
    }
    size_t full_length;
    int attachments[32];
    size_t attachment_count = 0;
    size_t control_capacity = header->msg_controllen;
    if (header->msg_control && control_capacity >= CMSG_LEN(0)) {
        attachment_count = (control_capacity - CMSG_LEN(0)) / sizeof(int);
        if (attachment_count > sizeof(attachments) / sizeof(int))
            attachment_count = sizeof(attachments) / sizeof(int);
    }
    bool control_truncated;
    int error = socket_transfer(WORS_SOCKET_RECV, fd, packet, capacity, flags, length, &full_length,
            attachments, &attachment_count, &control_truncated);
    if (error)
        return error;
    size_t copied = 0;
    for (int i = 0; i < header->msg_iovlen && copied < static_cast<size_t>(*length); ++i) {
        const auto &part = header->msg_iov[i];
        size_t remaining = *length - copied;
        size_t size = part.iov_len < remaining ? part.iov_len : remaining;
        if (size)
            memcpy(part.iov_base, packet + copied, size);
        copied += size;
    }
    header->msg_namelen = 0;
    header->msg_controllen = 0;
    header->msg_flags = full_length > copied ? MSG_TRUNC : 0;
    if (control_truncated)
        header->msg_flags |= MSG_CTRUNC;
    if (attachment_count) {
        auto control = static_cast<struct cmsghdr *>(header->msg_control);
        size_t bytes = attachment_count * sizeof(int);
        control->cmsg_len = CMSG_LEN(bytes);
        control->cmsg_level = SOL_SOCKET;
        control->cmsg_type = SCM_RIGHTS;
        memcpy(CMSG_DATA(control), attachments, bytes);
        header->msg_controllen = CMSG_SPACE(bytes) < control_capacity ? CMSG_SPACE(bytes) : control_capacity;
    }
    if (flags & MSG_TRUNC)
        *length = full_length;
    return 0;
}

int Sysdeps<Sendto>::operator()(int fd, const void *buffer, size_t size, int flags,
        const struct sockaddr *address, socklen_t address_length, ssize_t *length) {
    if (address || address_length)
        return EISCONN;
    if (flags & ~(MSG_NOSIGNAL | MSG_DONTWAIT))
        return ENOTSUP;
    return socket_transfer(WORS_SOCKET_SEND, fd, buffer, size, flags, length);
}

int Sysdeps<Recvfrom>::operator()(int fd, void *buffer, size_t size, int flags,
        struct sockaddr *, socklen_t *address_length, ssize_t *length) {
    if (flags & ~(MSG_NOSIGNAL | MSG_DONTWAIT | MSG_TRUNC))
        return ENOTSUP;
    size_t full_length;
    int error = socket_transfer(WORS_SOCKET_RECV, fd, buffer, size, flags, length, &full_length);
    if (error)
        return error;
    if (address_length)
        *address_length = 0;
    if (flags & MSG_TRUNC)
        *length = full_length;
    return 0;
}

} // namespace mlibc

extern "C" int pthread_getattr_np(pthread_t thread, pthread_attr_t *attr) {
    int error = pthread_attr_init(attr);
    if (error)
        return error;
    error = pthread_attr_get_np(thread, attr);
    if (error)
        pthread_attr_destroy(attr);
    return error;
}

static int control_thread(pthread_t thread, enum wors_call operation, void *output) {
    auto tcb = reinterpret_cast<Tcb *>(thread);
    if (__atomic_load_n(&tcb->didExit, __ATOMIC_ACQUIRE))
        return ESRCH;
    auto result = wors_call(operation, __atomic_load_n(&tcb->tid, __ATOMIC_ACQUIRE),
            reinterpret_cast<uintptr_t>(tcb), reinterpret_cast<uintptr_t>(output), 0);
    return result < 0 ? -result : 0;
}

int wors_thread_suspend(pthread_t thread) {
    return control_thread(thread, WORS_SUSPEND_THREAD, nullptr);
}

int wors_thread_resume(pthread_t thread) {
    return control_thread(thread, WORS_RESUME_THREAD, nullptr);
}

int wors_thread_get_registers(pthread_t thread, struct wors_thread_registers *registers) {
    return control_thread(thread, WORS_THREAD_REGISTERS, registers);
}

static int spawn_program(const char *path, const char *const argv[], int source_fd, int target_fd, pid_t *pid) {
    if (!path || !pid)
        return EINVAL;
    struct Argument { uintptr_t address; size_t length; };
    Argument arguments[16];
    size_t count = 0;
    if (argv) {
        for (; argv[count]; ++count) {
            if (count == sizeof(arguments) / sizeof(arguments[0]))
                return E2BIG;
            arguments[count] = {reinterpret_cast<uintptr_t>(argv[count]), strlen(argv[count])};
        }
    }
    intptr_t result;
    if (source_fd < 0) {
        result = wors_call(WORS_SPAWN_PROGRAM, reinterpret_cast<uintptr_t>(path), strlen(path),
                reinterpret_cast<uintptr_t>(arguments), count);
    } else {
        struct Spec { uintptr_t path; size_t path_length; uintptr_t arguments; size_t count; size_t source_fd; size_t target_fd; };
        Spec spec = {reinterpret_cast<uintptr_t>(path), strlen(path), reinterpret_cast<uintptr_t>(arguments), count,
            static_cast<size_t>(source_fd), static_cast<size_t>(target_fd)};
        result = wors_call(WORS_SPAWN_WITH_FD, reinterpret_cast<uintptr_t>(&spec), 0, 0, 0);
    }
    if (result < 0)
        return -result;
    *pid = result;
    return 0;
}

int wors_spawn_program(const char *path, const char *const argv[], pid_t *pid) {
    return spawn_program(path, argv, -1, -1, pid);
}

int wors_spawn_program_with_fd(const char *path, const char *const argv[], int source_fd, int target_fd, pid_t *pid) {
    if (source_fd < 0 || target_fd < 0)
        return EINVAL;
    return spawn_program(path, argv, source_fd, target_fd, pid);
}

int wors_wait_program(pid_t pid, int *status) {
    if (pid <= 0 || !status)
        return EINVAL;
    intptr_t result;
    do {
        result = wors_call(WORS_WAIT_PROGRAM, pid, reinterpret_cast<uintptr_t>(status), 0, 0);
    } while (result == -EINPROGRESS);
    return result < 0 ? -result : 0;
}

int wors_detach_program(pid_t pid) {
    auto result = wors_call(WORS_DETACH_PROGRAM, pid, 0, 0, 0);
    return result < 0 ? -result : 0;
}

int wors_terminate_program(pid_t pid) {
    auto result = wors_call(WORS_TERMINATE_PROGRAM, pid, 0, 0, 0);
    return result < 0 ? -result : 0;
}

int wors_shared_memory_create(size_t size) {
    auto result = wors_call(WORS_CREATE_SHARED_MEMORY, size, 0, 0, 0);
    if (result < 0) {
        errno = -result;
        return -1;
    }
    return result;
}
