.text
.globl _start
_start:
    cmpb $0x71, large_asset(%rip)
    jne fail
    cmpb $0x71, large_asset+196608(%rip)
    jne fail
    cmpb $0, far_data+3145728(%rip)
    jne fail
    movb $0x99, far_data+3145728(%rip)
    cmpb $0x99, far_data+3145728(%rip)
    jne fail

    sub $98304, %rsp
    cmpq $0, (%rsp)
    jne fail
    movq $73, (%rsp)
    cmpq $73, (%rsp)
    jne fail
    add $98304, %rsp

    xor %edi, %edi
    xor %esi, %esi
    call demo_display
    test %eax, %eax
    jz fail
    lea disk_pixel(%rip), %rdi
    mov $8, %esi
    mov $14, %r8d
    mov $1, %r10d
    mov $4, %eax
    int $0x80
    cmp $1, %rax
    jne fail
    lea greeting(%rip), %rdi
    mov $greeting_len, %esi
    mov $1, %eax
    int $0x80
    cmp $greeting_len, %rax
    jne fail
    mov $2, %eax
    int $0x80
    lea 30000(%rax), %r12
    mov $12345, %r14d
    pcmpeqb %xmm3, %xmm3
    mov $9, %eax
    int $0x80
    test %rax, %rax
    jne fail
    cmp $12345, %r14d
    jne fail
    pmovmskb %xmm3, %eax
    cmp $65535, %eax
    jne fail
    lea spinning(%rip), %rdi
    mov $spinning_len, %esi
    mov $1, %eax
    int $0x80
    cmp $spinning_len, %rax
    jne fail

wait_for_worker:
    lea key_event(%rip), %rdi
    xor %esi, %esi
    mov $11, %eax
    int $0x80
    test %rax, %rax
    jz wait_for_input
    cmp $-90, %rax
    je receive_worker
    cmp $-11, %rax
    jne fail
    mov $2, %eax
    int $0x80
    cmp %r12, %rax
    jb wait_for_worker
    jmp fail
receive_worker:
    mov $1, %esi
    mov $11, %eax
    int $0x80
    cmp $1, %rax
    jne fail
    cmpb $0x6d, key_event(%rip)
    jne fail
    movb $0x72, key_event(%rip)
    mov $10, %eax
    int $0x80
    cmp $1, %rax
    jne fail

wait_for_input:
    lea key_event(%rip), %rdi
    mov $6, %eax
    int $0x80
    cmp $1, %rax
    jne check_time
    cmpl $1, key_event(%rip)
    jne check_time
    cmpl $0x32, key_event+4(%rip)
    jne check_time
    cmpl $0, key_event+8(%rip)
    je input_done
check_time:
    mov $2, %eax
    int $0x80
    cmp %r12, %rax
    jb wait_for_input
    jmp fail
input_done:
    cmp $12345, %r14d
    jne fail
    pmovmskb %xmm3, %eax
    cmp $65535, %eax
    jne fail
    xor %edi, %edi
    jmp exit
fail:
    mov $1, %edi
exit:
    xor %eax, %eax
    int $0x80
    ud2
greeting:
    .ascii "WORS_METAL: disk program reached user mode\r\n"
.set greeting_len, . - greeting
spinning:
    .ascii "WORS_METAL: disk program polling without yielding\r\n"
.set spinning_len, . - spinning
disk_pixel:
    .byte 51, 177, 83, 0

.data
    .byte 0

.section .rodata
large_asset:
    .fill 196609, 1, 0x71

.bss
.balign 16
key_event:
    .skip 16
far_data:
    .skip 3145729

.section .note.GNU-stack,"",@progbits
