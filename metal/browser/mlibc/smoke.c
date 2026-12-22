#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <malloc.h>
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/utsname.h>
#include <time.h>
#include <unistd.h>
#include <wors/memory.h>
#include <wors/thread.h>
#include "user-api.h"

static _Thread_local int counter = 41;

static int verify_file(void) {
    struct utsname system;
    if (uname(&system) || strcmp(system.sysname, "WOrS") || strcmp(system.machine, "x86_64"))
        return 11;
    if (getuid() != 1000 || geteuid() != getuid() || getgid() != 1000 || getegid() != getgid()
        || getgroups(0, NULL) != 0)
        return 12;
    struct stat info;
    if (stat("/wors", &info) || !S_ISDIR(info.st_mode) || info.st_uid != getuid() || info.st_gid != getgid())
        return 1;
    if (access("/wors", R_OK | X_OK) || access("/wors/os/kernel.js", F_OK | R_OK)
        || access("/wors/os/kernel.js", W_OK) != -1 || errno != EACCES
        || access("/wors/nonexistent-file", F_OK) != -1 || errno != ENOENT
        || access("/wors", 8) != -1 || errno != EINVAL)
        return 7;
    int descriptor = open("/wors/os/kernel.js", O_RDONLY);
    if (descriptor < 0)
        return 2;
    if (fstat(descriptor, &info) || !S_ISREG(info.st_mode) || info.st_size < 1600)
        return 3;
    char sequential[1000];
    char positioned[1000];
    if (lseek(descriptor, 511, SEEK_SET) != 511
        || pread(descriptor, positioned, sizeof(positioned), 511) != sizeof(positioned)
        || lseek(descriptor, 0, SEEK_CUR) != 511
        || read(descriptor, sequential, sizeof(sequential)) != sizeof(sequential)
        || memcmp(sequential, positioned, sizeof(sequential)))
        return 4;
    int duplicate = dup(descriptor);
    if (duplicate < 0 || lseek(duplicate, -4, SEEK_END) != info.st_size - 4
        || read(descriptor, sequential, sizeof(sequential)) != 4
        || read(descriptor, sequential, sizeof(sequential)) != 0)
        return 5;
    if (close(duplicate) || close(descriptor) || read(descriptor, sequential, 1) != -1 || errno != EBADF)
        return 6;
    DIR *directory = opendir("/wors/os");
    if (!directory)
        return 8;
    int found = 0;
    struct dirent *item;
    while ((item = readdir(directory))) {
        if (!strcmp(item->d_name, "kernel.js") && item->d_type == DT_REG)
            found = 1;
    }
    rewinddir(directory);
    if (!found || !readdir(directory) || closedir(directory))
        return 9;
    char link_target[64];
    if (readlink("/wors/os/kernel.js", link_target, sizeof(link_target)) != -1 || errno != EINVAL
        || readlink("/wors/nonexistent-file", link_target, sizeof(link_target)) != -1 || errno != ENOENT)
        return 10;
    return 0;
}

static int verify_mappings(void) {
    const size_t page = 4096;
    const size_t initial = wors_resident_memory();
    const long total = sysconf(_SC_PHYS_PAGES);
    const long available = sysconf(_SC_AVPHYS_PAGES);
    if (total <= 0 || available < 3 || available > total || sysconf(_SC_NPROCESSORS_ONLN) != 1)
        return 9;
    char *area = mmap(NULL, 3 * page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (area == MAP_FAILED || wors_resident_memory() != initial
        || mprotect(area, 3 * page, PROT_READ | PROT_WRITE)
        || wors_resident_memory() != initial + 3 * page || sysconf(_SC_AVPHYS_PAGES) != available - 3)
        return 1;
    if (area[0] || area[page] || area[2 * page])
        return 2;
    if (mlock(area + 1, 2 * page) || munlock(area + 1, 2 * page))
        return 10;
    area[0] = 'a';
    area[page] = 'b';
    area[2 * page] = 'c';
    if (mprotect(area, page, PROT_NONE)
        || wors_call(WORS_WRITE_SERIAL, (uintptr_t)area, 1, 0, 0) != -EFAULT
        || mprotect(area, page, PROT_READ) || area[0] != 'a')
        return 3;
    if (mprotect(area, page, PROT_WRITE | PROT_EXEC) != -1 || errno != EACCES)
        return 4;
    if (posix_madvise(area, page, POSIX_MADV_DONTNEED) || area[0] != 'a'
        || madvise(area + page, page, MADV_DONTNEED) || area[page] != 0 || area[2 * page] != 'c')
        return 8;
    if (munmap(area + page, page) || mlock(area, 2 * page) != -1 || errno != ENOMEM
        || mprotect(area, 2 * page, PROT_READ) != -1 || errno != ENOMEM)
        return 5;
    char *replacement = mmap(area + page, page, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (replacement != area + page || replacement[0] || area[0] != 'a' || area[2 * page] != 'c')
        return 6;
    return munmap(area, 3 * page) || wors_resident_memory() != initial ||
        sysconf(_SC_AVPHYS_PAGES) != available ? 7 : 0;
}

static int verify_demand_mappings(void) {
    const size_t page = 4096;
    const size_t length = 1536ul * 1024 * 1024;
    const size_t initial = wors_resident_memory();
    volatile char *area = mmap(NULL, length, PROT_READ | PROT_WRITE,
        MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (area == MAP_FAILED || wors_resident_memory() != initial)
        return 1;
    if (area[0] || area[length - 1] || wors_resident_memory() != initial + 2 * page)
        return 2;
    area[0] = 42;
    area[length - 1] = 55;
    if (madvise((void *)area, page, MADV_DONTNEED) || wors_resident_memory() != initial + page
        || area[0] || area[length - 1] != 55)
        return 3;
    if (mprotect((void *)area, page, PROT_READ) || area[0]
        || munmap((void *)area, length) || wors_resident_memory() != initial)
        return 4;
    puts("WORS_DEMAND_MAPPING_VERIFIED");
    return 0;
}

struct thread_test {
    pthread_mutex_t mutex;
    pthread_cond_t condition;
    int complete;
};

static int stack_bounds(void) {
    pthread_attr_t attr;
    void *base;
    size_t size;
    int local;
    if (pthread_getattr_np(pthread_self(), &attr) || pthread_attr_getstack(&attr, &base, &size))
        return 1;
    pthread_attr_destroy(&attr);
    return (uintptr_t)&local < (uintptr_t)base || (uintptr_t)&local - (uintptr_t)base >= size;
}

static void *thread_entry(void *argument) {
    struct thread_test *test = argument;
    pthread_mutex_lock(&test->mutex);
    test->complete = counter == 41 && !stack_bounds() ? 1 : -1;
    counter = 100;
    errno = EINVAL;
    pthread_cond_signal(&test->condition);
    pthread_mutex_unlock(&test->mutex);
    return test;
}

static int verify_threads(void) {
    struct thread_test test = {PTHREAD_MUTEX_INITIALIZER, PTHREAD_COND_INITIALIZER, 0};
    pthread_t thread;
    if (stack_bounds() || pthread_mutex_lock(&test.mutex) || pthread_create(&thread, NULL, thread_entry, &test))
        return 1;
    while (!test.complete) {
        if (pthread_cond_wait(&test.condition, &test.mutex))
            return 2;
    }
    void *result;
    if (pthread_mutex_unlock(&test.mutex) || pthread_join(thread, &result)
        || test.complete != 1 || result != &test || counter != 42)
        return 3;
    struct timespec deadline;
    pthread_condattr_t attr;
    pthread_cond_t timer_cond;
    if (pthread_condattr_init(&attr) || pthread_condattr_setclock(&attr, CLOCK_MONOTONIC)
        || pthread_cond_init(&timer_cond, &attr) || clock_gettime(CLOCK_MONOTONIC, &deadline))
        return 4;
    deadline.tv_nsec += 15000000;
    if (deadline.tv_nsec >= 1000000000) {
        deadline.tv_nsec -= 1000000000;
        ++deadline.tv_sec;
    }
    if (pthread_mutex_lock(&test.mutex)
        || pthread_cond_timedwait(&timer_cond, &test.mutex, &deadline) != ETIMEDOUT
        || pthread_mutex_unlock(&test.mutex))
        return 5;
    pthread_cond_destroy(&timer_cond);
    pthread_condattr_destroy(&attr);
    pthread_cond_destroy(&test.condition);
    return pthread_mutex_destroy(&test.mutex) ? 6 : 0;
}

static void *wait_for_release(void *argument) {
    struct thread_test *test = argument;
    pthread_mutex_lock(&test->mutex);
    while (!test->complete)
        pthread_cond_wait(&test->condition, &test->mutex);
    pthread_mutex_unlock(&test->mutex);
    return NULL;
}

static int verify_process_capacity(void) {
    const size_t allocation_size = 16ul * 1024 * 1024;
    volatile char *allocation = malloc(allocation_size);
    if (!allocation)
        return 6;
    allocation[0] = 17;
    allocation[allocation_size - 1] = 29;
    if (allocation[0] != 17 || allocation[allocation_size - 1] != 29)
        return 7;
    free((void *)allocation);
    int descriptors[64];
    for (size_t i = 0; i < sizeof(descriptors) / sizeof(descriptors[0]); ++i) {
        descriptors[i] = dup(STDOUT_FILENO);
        if (descriptors[i] < 0)
            return 1;
    }
    for (size_t i = 0; i < sizeof(descriptors) / sizeof(descriptors[0]); ++i)
        if (close(descriptors[i]))
            return 2;
    struct thread_test test = {PTHREAD_MUTEX_INITIALIZER, PTHREAD_COND_INITIALIZER, 0};
    pthread_attr_t attr;
    if (pthread_attr_init(&attr) || pthread_attr_setstacksize(&attr, 128 * 1024))
        return 3;
    pthread_t threads[40];
    for (size_t i = 0; i < sizeof(threads) / sizeof(threads[0]); ++i)
        if (pthread_create(&threads[i], &attr, wait_for_release, &test))
            return 4;
    pthread_mutex_lock(&test.mutex);
    test.complete = 1;
    pthread_cond_broadcast(&test.condition);
    pthread_mutex_unlock(&test.mutex);
    for (size_t i = 0; i < sizeof(threads) / sizeof(threads[0]); ++i)
        if (pthread_join(threads[i], NULL))
            return 5;
    pthread_attr_destroy(&attr);
    pthread_cond_destroy(&test.condition);
    pthread_mutex_destroy(&test.mutex);
    puts("WORS_PROCESS_CAPACITY_VERIFIED");
    return 0;
}

static void *write_pipe(void *argument) {
    int fd = *(const int *)argument;
    return (void *)(intptr_t)(write(fd, "glib", 4) == 4 ? 0 : 1);
}

struct suspend_test {
    int count;
    int stop;
};

static void *count_until_stopped(void *argument) {
    struct suspend_test *test = argument;
    while (!__atomic_load_n(&test->stop, __ATOMIC_ACQUIRE)) {
        __atomic_add_fetch(&test->count, 1, __ATOMIC_RELEASE);
        wors_call(WORS_YIELD, 0, 0, 0, 0);
    }
    return argument;
}

static int verify_suspension(void) {
    struct suspend_test test = {0};
    pthread_t worker;
    if (wors_thread_suspend(pthread_self()) != EINVAL ||
            pthread_create(&worker, NULL, count_until_stopped, &test))
        return 1;
    while (!__atomic_load_n(&test.count, __ATOMIC_ACQUIRE))
        wors_call(WORS_YIELD, 0, 0, 0, 0);
    struct wors_thread_registers registers;
    if (wors_thread_get_registers(worker, &registers) != EINVAL ||
            wors_thread_suspend(worker) || wors_thread_get_registers(worker, &registers))
        return 2;
    pthread_attr_t attr;
    void *base;
    size_t size;
    if (pthread_getattr_np(worker, &attr) || pthread_attr_getstack(&attr, &base, &size) ||
            (uintptr_t)registers.stackPointer < (uintptr_t)base ||
            (uintptr_t)registers.stackPointer - (uintptr_t)base >= size || !registers.instructionPointer)
        return 3;
    pthread_attr_destroy(&attr);
    int count = __atomic_load_n(&test.count, __ATOMIC_ACQUIRE);
    for (int i = 0; i < 4; ++i)
        wors_call(WORS_YIELD, 0, 0, 0, 0);
    if (count != __atomic_load_n(&test.count, __ATOMIC_ACQUIRE) || wors_thread_resume(worker))
        return 4;
    while (count == __atomic_load_n(&test.count, __ATOMIC_ACQUIRE))
        wors_call(WORS_YIELD, 0, 0, 0, 0);
    __atomic_store_n(&test.stop, 1, __ATOMIC_RELEASE);
    void *result;
    return pthread_join(worker, &result) || result != &test ? 5 : 0;
}

static int verify_pipe(void) {
    int fds[2];
    if (pipe2(fds, O_CLOEXEC | O_NONBLOCK))
        return 1;
    int check_flags = fcntl(fds[0], F_DUPFD_CLOEXEC, 20);
    if (getpid() <= 0 || check_flags < 20 || fcntl(check_flags, F_GETFD) != FD_CLOEXEC
        || fcntl(check_flags, F_SETFL, O_RDONLY) || fcntl(fds[0], F_GETFL) != O_RDONLY
        || fcntl(fds[0], F_SETFL, O_NONBLOCK) || fcntl(check_flags, F_GETFL) != O_NONBLOCK
        || close(check_flags))
        return 7;
    struct pollfd item = { .fd = fds[0], .events = POLLIN };
    char bytes[4];
    if (read(fds[0], bytes, sizeof(bytes)) != -1 || errno != EAGAIN
        || poll(&item, 1, 0) != 0 || poll(&item, 1, 15) != 0)
        return 2;
    pthread_t writer;
    if (pthread_create(&writer, NULL, write_pipe, &fds[1]))
        return 3;
    if (poll(&item, 1, 1500) != 1 || item.revents != POLLIN
        || read(fds[0], bytes, sizeof(bytes)) != sizeof(bytes) || memcmp(bytes, "glib", 4))
        return 4;
    void *result;
    int duplicate = dup(fds[1]);
    if (pthread_join(writer, &result) || result || duplicate < 0 || close(fds[1])
        || poll(&item, 1, 0) != 0 || close(duplicate) || poll(&item, 1, 0) != 1 || item.revents != POLLHUP
        || read(fds[0], bytes, sizeof(bytes)) != 0)
        return 5;
    return close(fds[0]) ? 6 : 0;
}

static int verify_entropy(void) {
    unsigned char first[32];
    if (getentropy(first, sizeof(first)) < 0) {
        if (errno != ENODEV)
            return 1;
        return open("/dev/urandom", O_RDONLY) == -1 && errno == ENODEV ? 0 : 2;
    }

    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    struct stat info;
    unsigned char second[32];
    if (fd < 0 || fstat(fd, &info) || !S_ISCHR(info.st_mode) || isatty(fd)
        || errno != ENOTTY || read(fd, second, sizeof(second)) != sizeof(second) || close(fd))
        return 3;
    if (!memcmp(first, second, sizeof(first)))
        return 4;
    puts("WORS_ENTROPY_VERIFIED");
    return 0;
}

int main(void) {
    errno = 0;
    if (getauxval(AT_SECURE) != 0 || errno != 0 || getauxval(AT_PAGESZ) != 4096)
        return 5;
    char *buffer = malloc(32);
    if (!buffer || malloc_usable_size(buffer) < 32)
        return 1;
    memcpy(buffer, "mlibc guest", sizeof("mlibc guest"));
    struct timespec before;
    struct timespec after;
    if (clock_gettime(CLOCK_MONOTONIC, &before) || write(-1, buffer, 1) != -1 || errno != EBADF)
        return 2;
    wors_call(WORS_YIELD, 0, 0, 0, 0);
    if (clock_gettime(CLOCK_MONOTONIC, &after) || after.tv_sec < before.tv_sec
        || (after.tv_sec == before.tv_sec && after.tv_nsec < before.tv_nsec)
        || errno != EBADF || ++counter != 42 || strcmp(buffer, "mlibc guest"))
        return 3;
    uintptr_t sleep_start = wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0);
    struct timespec sleep_duration = {.tv_nsec = 20000000};
    if (nanosleep(&sleep_duration, NULL) || wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0) - sleep_start < 20)
        return 6;
    int file_result = verify_file();
    if (file_result)
        return 10 + file_result;
    int mapping_result = verify_mappings();
    if (mapping_result)
        return 20 + mapping_result;
    int demand_result = verify_demand_mappings();
    if (demand_result)
        return 70 + demand_result;
    int thread_result = verify_threads();
    if (thread_result)
        return 30 + thread_result;
    int capacity_result = verify_process_capacity();
    if (capacity_result)
        return 80 + capacity_result;
    int pipe_result = verify_pipe();
    if (pipe_result)
        return 40 + pipe_result;
    int entropy_result = verify_entropy();
    if (entropy_result)
        return 50 + entropy_result;
    int suspension_result = verify_suspension();
    if (suspension_result)
        return 60 + suspension_result;
    puts("WORS_THREAD_SUSPEND_VERIFIED");
    puts("mlibc guest passed");
    free(buffer);
    return fflush(stdout) == EOF ? 4 : 0;
}
