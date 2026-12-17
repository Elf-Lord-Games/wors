#ifndef WORS_PROCESS_H
#define WORS_PROCESS_H

#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

int wors_spawn_program(const char *path, const char *const argv[], pid_t *pid);
int wors_spawn_program_with_fd(const char *path, const char *const argv[], int source_fd, int target_fd, pid_t *pid);
int wors_wait_program(pid_t pid, int *status);
int wors_detach_program(pid_t pid);
int wors_terminate_program(pid_t pid);

#ifdef __cplusplus
}
#endif

#endif
