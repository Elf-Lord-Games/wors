ENTRY(_start)
PHDRS {
    code PT_LOAD FLAGS(5);
    data PT_LOAD FLAGS(6);
}
SECTIONS {
    . = 0x8000001000;
    .text : { *(.text) } :code
    . = ALIGN(4096);
    .data : { *(.data) } :data
    .bss : { *(.bss) } :data
}
