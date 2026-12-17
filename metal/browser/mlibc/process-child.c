#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include "user-api.h"

int main(int argc, char **argv) {
    puts("WORS_PROCESS_CHILD_STARTED");
    fflush(stdout);
    if (argc != 3 || strcmp(argv[0], "process-child") || strcmp(argv[1], "standalone WOrS") ||
            !argv[2] || argv[3] || getpid() <= 0)
        return 1;
    puts("WORS_CHILD_ARGUMENTS_VERIFIED");
    if (!strcmp(argv[2], "first"))
        return 17;
    if (!strcmp(argv[2], "wait")) {
        for (;;)
            wors_call(WORS_YIELD, 0, 0, 0, 0);
    }
    return !strcmp(argv[2], "second") ? 23 : 2;
}
