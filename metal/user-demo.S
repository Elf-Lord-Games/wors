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

.data
initialized:
    .long 19

.bss
.p2align 3
scratch:
    .zero 8
