#ifndef WORS_PROCESS_H
#define WORS_PROCESS_H

#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

int wors_spawn_program(const char *path, const char *const argv[], pid_t *pid);
int wors_wait_program(pid_t pid, int *status);

#ifdef __cplusplus
}
#endif

#endif
