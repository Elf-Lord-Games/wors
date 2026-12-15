// wc for WASI: lines, words and bytes of files (through WASI preopens) or stdin.
// Build: node scripts/build-wasi-demos.mjs (see README.md)
#include <ctype.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

static int count(FILE *f, const char *name, long totals[3]) {
  long lines = 0, words = 0, bytes = 0;
  int c, inword = 0;
  while ((c = getc(f)) != EOF) {
    bytes++;
    if (c == '\n') lines++;
    if (isspace(c)) inword = 0;
    else if (!inword) { inword = 1; words++; }
  }
  printf("%7ld %7ld %7ld%s%s\n", lines, words, bytes, name ? " " : "", name ? name : "");
  totals[0] += lines; totals[1] += words; totals[2] += bytes;
  return 0;
}

int main(int argc, char **argv) {
  long totals[3] = {0, 0, 0};
  int status = 0;
  if (argc < 2) return count(stdin, NULL, totals);
  for (int i = 1; i < argc; i++) {
    FILE *f = fopen(argv[i], "r");
    if (!f) { fprintf(stderr, "wc: %s: %s\n", argv[i], strerror(errno)); status = 1; continue; }
    count(f, argv[i], totals);
    fclose(f);
  }
  if (argc > 2) printf("%7ld %7ld %7ld total\n", totals[0], totals[1], totals[2]);
  return status;
}
