#ifndef WORS_THREAD_H
#define WORS_THREAD_H

#include <pthread.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

struct wors_thread_registers {
    void *stackPointer;
    uintptr_t general[15];
    uintptr_t instructionPointer;
};

int wors_thread_suspend(pthread_t thread);
int wors_thread_resume(pthread_t thread);
int wors_thread_get_registers(pthread_t thread, struct wors_thread_registers *registers);

#ifdef __cplusplus
}
#endif

#endif
