#include <errno.h>
#include <stdio.h>
#include <unistd.h>
#include <wors/process.h>

int main(void) {
    puts("WORS_PROCESS_PARENT_STARTED");
    fflush(stdout);
    const char *first[] = {"process-child", "standalone WOrS", "first", NULL};
    const char *second[] = {"process-child", "standalone WOrS", "second", NULL};
    pid_t one;
    pid_t two;
    if (wors_spawn_program("/EFI/WORS/missing.elf", first, &one) != ENOENT ||
            wors_spawn_program("/EFI/WORS/process-child.elf", first, &one) ||
            wors_spawn_program("/EFI/WORS/process-child.elf", second, &two) ||
            one <= 0 || two <= 0 || one == two || one == getpid() || two == getpid())
        return 1;
    int status;
    if (wors_wait_program(two, &status) || status != 23 ||
            wors_wait_program(one, &status) || status != 17 || wors_wait_program(one, &status) != ECHILD)
        return 2;
    puts("WORS_PROCESS_SPAWN_PASSED");
    return 0;
}
