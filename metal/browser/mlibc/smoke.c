#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include "user-api.h"

static _Thread_local int counter = 41;

static int verify_file(void) {
    struct stat info;
    if (stat("/wors", &info) || !S_ISDIR(info.st_mode))
        return 1;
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
    if (lseek(descriptor, -4, SEEK_END) != info.st_size - 4
        || read(descriptor, sequential, sizeof(sequential)) != 4
        || read(descriptor, sequential, sizeof(sequential)) != 0)
        return 5;
    if (close(descriptor) || read(descriptor, sequential, 1) != -1 || errno != EBADF)
        return 6;
    return 0;
}

static int verify_mappings(void) {
    const size_t page = 4096;
    char *area = mmap(NULL, 3 * page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (area == MAP_FAILED || mprotect(area, 3 * page, PROT_READ | PROT_WRITE))
        return 1;
    if (area[0] || area[page] || area[2 * page])
        return 2;
    area[0] = 'a';
    area[page] = 'b';
    area[2 * page] = 'c';
    if (mprotect(area, page, PROT_NONE)
        || wors_call(WORS_WRITE_SERIAL, (uintptr_t)area, 1, 0, 0) != -EFAULT
        || mprotect(area, page, PROT_READ) || area[0] != 'a')
        return 3;
    if (mprotect(area, page, PROT_WRITE | PROT_EXEC) != -1 || errno != EACCES)
        return 4;
    if (munmap(area + page, page) || mprotect(area, 2 * page, PROT_READ) != -1 || errno != ENOMEM)
        return 5;
    char *replacement = mmap(area + page, page, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (replacement != area + page || replacement[0] || area[0] != 'a' || area[2 * page] != 'c')
        return 6;
    return munmap(area, 3 * page) ? 7 : 0;
}

int main(void) {
    char *buffer = malloc(32);
    if (!buffer)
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
    int file_result = verify_file();
    if (file_result)
        return 10 + file_result;
    int mapping_result = verify_mappings();
    if (mapping_result)
        return 20 + mapping_result;
    puts("mlibc guest passed");
    free(buffer);
    return fflush(stdout) == EOF ? 4 : 0;
}
