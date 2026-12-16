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
disk_pixel:
    .byte 51, 177, 83, 0

.data
    .byte 0

.section .rodata
large_asset:
    .fill 196609, 1, 0x71

.bss
far_data:
    .skip 3145729

.section .note.GNU-stack,"",@progbits
