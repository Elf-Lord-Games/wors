ENTRY(_start)
PHDRS {
    code PT_LOAD FILEHDR PHDRS FLAGS(5);
    data PT_LOAD FLAGS(6);
    tls PT_TLS FLAGS(4);
}
SECTIONS {
    . = 0x8000000000 + SIZEOF_HEADERS;
    .text : { *(.text .text.*) *(.rodata .rodata.*) } :code
    . = ALIGN(4096);
    .tdata : { *(.tdata .tdata.*) } :data :tls
    .tbss : { *(.tbss .tbss.*) } :data :tls
    .data : { *(.data .data.* .got .got.*) } :data
    .preinit_array : { *(.preinit_array .preinit_array.*) } :data
    .init_array : { *(SORT_BY_INIT_PRIORITY(.init_array.*)) *(.init_array) } :data
    .fini_array : { *(SORT_BY_INIT_PRIORITY(.fini_array.*)) *(.fini_array) } :data
    .bss : { *(.bss .bss.* COMMON) } :data
}
