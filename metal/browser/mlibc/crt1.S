.text
.global _start
.type _start, @function
_start:
    xor %ebp, %ebp
    # argc=0, empty argv and environment, then the auxiliary vector.
    # The static loader reads its program headers from the mapped ELF header.
    sub $80, %rsp
    mov %rsp, %rdi
    xor %eax, %eax
    mov $10, %ecx
    cld
    rep stosq
    movq $23, 24(%rsp)   # AT_SECURE = 0. WOrS has no set-ID execution.
    movq $6, 40(%rsp)    # AT_PAGESZ
    movq $4096, 48(%rsp)
    mov %rsp, %rdi
    lea main(%rip), %rsi
    call __mlibc_entry
    ud2
.size _start, .-_start

.global __wors_start_thread
.type __wors_start_thread, @function
__wors_start_thread:
    xor %ebp, %ebp
    pop %rdi
    pop %rsi
    call __wors_enter_thread
    ud2
.size __wors_start_thread, .-__wors_start_thread
.section .note.GNU-stack,"",@progbits
