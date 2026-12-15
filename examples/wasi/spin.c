// Counts forever, so there's something to stop with Ctrl+C (or Task Manager).
// Build: node scripts/build-wasi-demos.mjs (see README.md)
#include <stdio.h>

int main(void) {
  volatile unsigned long long n = 0;
  printf("spinning; press Ctrl+C to stop\n");
  fflush(stdout);
  for (;;) n++;
}
