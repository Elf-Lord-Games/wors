#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include "user-api.h"

static _Thread_local int counter = 41;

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
    puts("mlibc guest passed");
    free(buffer);
    return fflush(stdout) == EOF ? 4 : 0;
}
