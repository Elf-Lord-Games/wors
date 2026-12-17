.text
.global _start
.type _start, @function
_start:
    xor %ebp, %ebp
    # The kernel supplies argc, argv, envp and the auxiliary vector.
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
