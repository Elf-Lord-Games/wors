// cp for WASI: copies a file, uppercasing it with -u. Writes go through WASI's
// path_open and fd_write to the WOrS filesystem.
// Build: node scripts/build-wasi-demos.mjs (see README.md)
#include <ctype.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
  int upper = argc > 1 && strcmp(argv[1], "-u") == 0;
  if (argc - upper != 3) { fprintf(stderr, "usage: cp [-u] <from> <to>\n"); return 2; }
  const char *from = argv[1 + upper], *to = argv[2 + upper];
  FILE *in = fopen(from, "rb");
  if (!in) { fprintf(stderr, "cp: %s: %s\n", from, strerror(errno)); return 1; }
  FILE *out = fopen(to, "wb");
  if (!out) { fprintf(stderr, "cp: %s: %s\n", to, strerror(errno)); fclose(in); return 1; }
  long n = 0;
  int c;
  while ((c = getc(in)) != EOF) { putc(upper ? toupper(c) : c, out); n++; }
  fclose(in);
  if (fclose(out)) { fprintf(stderr, "cp: %s: %s\n", to, strerror(errno)); return 1; }
  printf("copied %ld bytes from %s to %s\n", n, from, to);
  return 0;
}
