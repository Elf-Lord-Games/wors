.text
.global _start
.type _start, @function
_start:
    xor %ebp, %ebp
    # argc=0, empty argv, empty environment, and AT_NULL.
    # The static loader reads its program headers from the mapped ELF header.
    sub $48, %rsp
    mov %rsp, %rdi
    xor %eax, %eax
    mov $6, %ecx
    cld
    rep stosq
    mov %rsp, %rdi
    lea main(%rip), %rsi
    call __mlibc_entry
    ud2
.size _start, .-_start
.section .note.GNU-stack,"",@progbits
