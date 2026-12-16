.text
.globl _start
_start:
    # A supervisor-only pointer must come back as EFAULT.
    mov %rdx, %rdi
    mov $1, %esi
    mov $1, %eax
    int $0x80
    cmp $-14, %rax
    jne fail

    mov $99, %eax
    int $0x80
    cmp $-38, %rax
    jne fail

    mov $2, %eax
    int $0x80
    test %rax, %rax
    jle fail
    mov %rax, %r11
    mov $1000000, %ecx
wait_for_tick:
    mov $2, %eax
    int $0x80
    cmp %r11, %rax
    ja clock_advanced
    pause
    loop wait_for_tick
    jmp fail
clock_advanced:

    lea greeting(%rip), %rdi
    mov $greeting_len, %esi
    mov $1, %eax
    mov $123, %r11d
    int $0x80
    cmp $greeting_len, %rax
    jne fail
    cmp $123, %r11d
    jne fail

    test %r9, %r9
    jz data_checks
    lea asset_path(%rip), %rdi
    mov $asset_path_len, %esi
    lea greeting(%rip), %r8
    mov $8192, %r10d
    mov $3, %eax
    int $0x80
    cmp $-14, %rax
    jne fail

    lea asset_buffer(%rip), %r8
    mov $8122, %r10d
    mov $3, %eax
    int $0x80
    cmp $-105, %rax
    jne fail

    mov $8192, %r10d
    mov $3, %eax
    int $0x80
    cmp $8123, %rax
    jne fail
    xor %r11d, %r11d
check_byte:
    imul $17, %r11d, %eax
    add $3, %eax
    cmp (%r8,%r11), %al
    jne fail
    inc %r11d
    cmp $8123, %r11d
    jne check_byte
    lea read_ok(%rip), %rdi
    mov $read_ok_len, %esi
    mov $1, %eax
    int $0x80
    cmp $read_ok_len, %rax
    jne fail

data_checks:
    mov $5, %eax
    int $0x80
    cmp $16, %eax
    jb exit_checks
    mov %rax, %r11
    shr $32, %r11
    cmp $14, %r11d
    jb exit_checks

    # A row that extends beyond the visible width must fail.
    mov %eax, %esi
    lea tile_row(%rip), %rdi
    mov $8, %r8d
    mov $8, %r10d
    mov $4, %eax
    int $0x80
    cmp $-22, %rax
    jne fail

    mov %rdx, %rdi
    mov $8, %esi
    mov $4, %eax
    int $0x80
    cmp $-14, %rax
    jne fail

    lea tile_row(%rip), %rdi
draw_row:
    mov $4, %eax
    int $0x80
    cmp $8, %rax
    jne fail
    inc %r8d
    cmp $14, %r8d
    jb draw_row

exit_checks:
    mov initialized(%rip), %eax
    cmp $19, %eax
    jne fail
    cmpq $0, scratch(%rip)
    jne fail
    add $23, %eax
    mov %rax, scratch(%rip)
    pushq scratch(%rip)
    pop %rdi
    xor %eax, %eax
    int $0x80
    ud2
fail:
    xor %edi, %edi
    xor %eax, %eax
    int $0x80
    ud2

greeting:
    .ascii "WORS_METAL: user syscall write verified\r\n"
.set greeting_len, . - greeting
asset_path:
    .ascii "/runtime/dist/Standalone Test Asset.html"
.set asset_path_len, . - asset_path
read_ok:
    .ascii "WORS_METAL: user syscall file read verified\r\n"
.set read_ok_len, . - read_ok
.p2align 2
tile_row:
    .rept 4
    .byte 247, 43, 129, 0
    .byte 23, 212, 252, 0
    .endr

.data
initialized:
    .long 19

.bss
.p2align 3
scratch:
    .zero 8
.balign 4096
asset_buffer:
    .zero 8192
