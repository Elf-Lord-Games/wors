// WASI hello: arguments, environment, clocks, random numbers and stdin.
// Build: node scripts/build-wasi-demos.mjs (see README.md)
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

int main(int argc, char **argv) {
  printf("Hello from WASI on WOrS!\n");
  for (int i = 1; i < argc; i++) printf("argv[%d] = %s\n", i, argv[i]);
  const char *home = getenv("HOME"), *pwd = getenv("PWD");
  printf("HOME=%s PWD=%s\n", home ? home : "(unset)", pwd ? pwd : "(unset)");
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  char when[32];
  strftime(when, sizeof when, "%Y-%m-%d", gmtime(&ts.tv_sec));
  printf("today (UTC) is %s\n", when);
  unsigned char dice;
  arc4random_buf(&dice, 1);
  printf("a die says %d\n", dice % 6 + 1);
  if (argc > 1 && strcmp(argv[1], "--stdin") == 0) {
    char line[256];
    while (fgets(line, sizeof line, stdin)) printf("stdin: %s", line);
  }
  return 0;
}
