#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    printf("Hello from ARMv4T inside QuickJS inside WebAssembly!\n");
    for (int i = 1; i < argc; ++i) printf("argv[%d] = %s\n", i, argv[i]);
    if (argc > 1 && strcmp(argv[1], "--file") == 0) {
        FILE *f = fopen("arm-output.txt", "w");
        if (!f) { perror("fopen"); return 1; }
        fputs("Written by an ARM Linux executable.\n", f);
        return fclose(f) != 0;
    }
    return 0;
}
