.text
.globl _start
_start:
    pmovmskb %xmm0, %eax
    test %eax, %eax
    jne fail
    pcmpeqb %xmm0, %xmm0
    sub $8, %rsp
    movl $0x3f80, (%rsp)
    ldmxcsr (%rsp)
    mov $2, %eax
    int $0x80
    stmxcsr (%rsp)
    cmpl $0x3f80, (%rsp)
    jne fail
    movl $0x1f80, (%rsp)
    ldmxcsr (%rsp)
    add $8, %rsp
    pmovmskb %xmm0, %eax
    cmp $65535, %eax
    jne fail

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
    mov %rdx, %rdi
    mov %r9d, %esi
    call demo_display
    test %eax, %eax
    jz fail
    mov initialized(%rip), %eax
    cmp $19, %eax
    jne fail
    cmpq $0, scratch(%rip)
    jne fail
    add $23, %eax
    mov %rax, scratch(%rip)
    pushq scratch(%rip)
    pop %rdi
    mov $123, %ebx
    mov $456, %r12d
    pcmpeqb %xmm15, %xmm15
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

.section .note.GNU-stack,"",@progbits
