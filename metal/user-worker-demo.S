.text
.globl _start
_start:
    mov $6, %eax
    int $0x80
    cmp $-19, %rax
    jne fail
    mov $4, %eax
    int $0x80
    cmp $-19, %rax
    jne fail

    lea ready(%rip), %rdi
    mov $ready_len, %esi
    mov $1, %eax
    int $0x80
    cmp $ready_len, %rax
    jne fail

    mov $2, %eax
    int $0x80
    lea 1500(%rax), %r12
    mov $8472, %r14d
    movd %r14d, %xmm3
    movl $827, counter(%rip)
    movb $0x6d, message(%rip)
    lea message(%rip), %rdi
    mov $1, %esi
    mov $10, %eax
    int $0x80
    cmp $1, %rax
    jne fail
    mov $2, %eax
    int $0x80
    lea 15000(%rax), %r13
receive:
    mov $9, %eax
    int $0x80
    mov $11, %eax
    int $0x80
    cmp $1, %rax
    je received
    cmp $-11, %rax
    jne fail
    mov $2, %eax
    int $0x80
    cmp %r13, %rax
    jb receive
    jmp fail
received:
    cmpb $0x72, message(%rip)
    jne fail
work:
    mov $9, %eax
    int $0x80
    test %rax, %rax
    jne fail
    cmp $8472, %r14d
    jne fail
    movd %xmm3, %eax
    cmp $8472, %eax
    jne fail
    cmpl $827, counter(%rip)
    jne fail
    mov $2, %eax
    int $0x80
    cmp %r12, %rax
    jb work
    xor %edi, %edi
    jmp exit
fail:
    mov $1, %edi
exit:
    xor %eax, %eax
    int $0x80
    ud2

ready:
    .ascii "WORS_METAL: background program reached user mode\r\n"
.set ready_len, . - ready

.data
counter:
    .long 0
message:
    .byte 0

.section .note.GNU-stack,"",@progbits
