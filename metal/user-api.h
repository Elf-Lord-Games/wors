#ifndef WORS_USER_API_H
#define WORS_USER_API_H

#include <stddef.h>
#include <stdint.h>

enum wors_call {
    WORS_EXIT = 0,
    WORS_WRITE_SERIAL = 1,
    WORS_MONOTONIC_MS = 2,
    WORS_READ_FILE = 3,
    WORS_PRESENT_ROW = 4,
    WORS_DISPLAY_SIZE = 5,
    WORS_POLL_INPUT = 6,
    WORS_ALLOCATE = 7,
    WORS_RELEASE = 8,
    WORS_YIELD = 9,
    WORS_SEND = 10,
    WORS_RECEIVE = 11,
    WORS_SET_THREAD_POINTER = 12,
    WORS_OPEN_READ = 13,
    WORS_CLOSE_FD = 14,
    WORS_READ_FD = 15,
    WORS_PREAD_FD = 16,
    WORS_SEEK_FD = 17,
    WORS_FILE_INFO = 18,
    WORS_WRITE_FD = 19,
    WORS_MAP_ANONYMOUS = 20,
    WORS_UNMAP = 21,
    WORS_PROTECT = 22,
    WORS_CREATE_THREAD = 23,
    WORS_EXIT_THREAD = 24,
    WORS_GET_TID = 25,
    WORS_WAIT_WORD = 26,
    WORS_WAKE_WORD = 27,
    WORS_REALTIME_MS = 28,
    WORS_PIPE = 29,
    WORS_POLL = 30,
    WORS_DUP_FD = 31,
    WORS_GET_PID = 32,
    WORS_FD_CONTROL = 33,
    WORS_MEMORY_ADVICE = 34,
    WORS_RESIDENT_MEMORY = 35,
    WORS_GET_ENTROPY = 36,
    WORS_GET_MAIN_STACK = 37,
    WORS_SUSPEND_THREAD = 38,
    WORS_RESUME_THREAD = 39,
    WORS_THREAD_REGISTERS = 40,
    WORS_MEMORY_PAGES = 41,
    WORS_SPAWN_PROGRAM = 42,
    WORS_WAIT_PROGRAM = 43,
    WORS_SOCKETPAIR = 44,
    WORS_SPAWN_WITH_FD = 45,
    WORS_SOCKET_SEND = 46,
    WORS_SOCKET_RECV = 47,
    WORS_SOCKET_STATUS = 48,
    WORS_DETACH_PROGRAM = 49,
    WORS_TERMINATE_PROGRAM = 50,
    WORS_CREATE_SHARED_MEMORY = 51,
    WORS_MAP_SHARED_MEMORY = 52,
    WORS_SHARED_MEMORY_SIZE = 53,
    WORS_DIRECTORY_NEXT = 54,
    WORS_RESIDENT_RANGE = 55,
};

enum wors_fd_control { WORS_FD_GET_CLOEXEC, WORS_FD_SET_CLOEXEC, WORS_FD_GET_STATUS, WORS_FD_SET_STATUS };
enum wors_map_flag { WORS_MAP_NORESERVE = 1 };
enum wors_fd_flag { WORS_FD_WRITABLE = 1, WORS_FD_NONBLOCK = 2, WORS_FD_CLOEXEC = 4, WORS_FD_READWRITE = 8, WORS_FD_DIRECTORY = 16 };
enum wors_file_kind { WORS_REGULAR_FILE = 1, WORS_DIRECTORY = 2, WORS_CONSOLE = 3, WORS_FIFO = 4, WORS_ENTROPY_DEVICE = 5, WORS_SOCKET = 6, WORS_SHARED_MEMORY = 7 };
struct wors_file_info {
    uint64_t size;
    uint64_t kind;
};

enum wors_input_kind { WORS_KEY = 1, WORS_POINTER = 2 };

struct wors_input {
    uint32_t kind;
    int32_t first;
    int32_t second;
    int32_t third;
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
