/* A freestanding, static Linux EABI program. No libc or WOrS-specific API. */
static long call(long number, long a, long b, long c) {
    register long r0 __asm__("r0") = a;
    register long r1 __asm__("r1") = b;
    register long r2 __asm__("r2") = c;
    register long r7 __asm__("r7") = number;
    __asm__ volatile("svc 0" : "+r"(r0) : "r"(r1), "r"(r2), "r"(r7) : "memory", "cc");
    return r0;
}
static unsigned length(const char *s) { unsigned n = 0; while (s[n]) ++n; return n; }
static void print(const char *s) { call(4, 1, (long)s, length(s)); }
__attribute__((used, noreturn)) void start(unsigned *stack) {
    unsigned argc = *stack;
    char **argv = (char **)(stack + 1);
    print("Hello from ARMv4T inside QuickJS inside WebAssembly!\n");
    for (unsigned i = 1; i < argc; ++i) { print("argument: "); print(argv[i]); print("\n"); }
    if (argc > 1 && argv[1][0] == '-' && argv[1][1] == 'f') {
        long fd = call(5, (long)"arm-output.txt", 1 | 64 | 512, 0644);
        if (fd < 0) { call(1, 1, 0, 0); for (;;) {} }
        const char *text = "Written by an ARM Linux executable.\n";
        call(4, fd, (long)text, length(text)); call(6, fd, 0, 0);
    }
    call(1, 0, 0, 0);
    for (;;) {}
}
__attribute__((naked, noreturn)) void _start(void) {
    __asm__ volatile("mov r0, sp\nb start");
}
