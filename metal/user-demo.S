.text
.globl _start
_start:
    mov initialized(%rip), %eax
    cmp $19, %eax
    jne fail
    cmpq $0, scratch(%rip)
    jne fail
    add $23, %eax
    mov %rax, scratch(%rip)
    pushq scratch(%rip)
    pop %rax
    int $0x80
    ud2
fail:
    xor %eax, %eax
    int $0x80
    ud2

.data
initialized:
    .long 19

.bss
.p2align 3
scratch:
    .zero 8
