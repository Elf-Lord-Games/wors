const std = @import("std");
const cpu = @import("cpu.zig");
const memory = @import("memory.zig");
const timer = @import("timer.zig");
const elf = @import("user-elf.zig");

const page_size = memory.page_size;
const code_address = 1 << 39; // PML4 slot 1, above the kernel's identity map.
const image_pages = 16;
const stack_index = image_pages + 1; // Leave an unmapped guard page below the stack.
const stack_top = code_address + (stack_index + 1) * page_size;
const demo = @embedFile(".cache/user-demo.elf");
const user_readonly: u64 = 0x05; // Present and user-accessible.
const user_writable: u64 = user_readonly | 0x02;
const user_address_end = stack_top;

var active_pages: ?*const [512]u64 = null;
var console: *const fn ([]const u8) void = undefined;

export var wors_user_saved_stack: usize = 0;
export var wors_user_saved_ip: usize = 0;

export fn wors_user_resume() callconv(.naked) void {
    asm volatile (
        \\movw $0x10, %%cx
        \\movw %%cx, %%ss
        \\movw %%cx, %%ds
        \\movw %%cx, %%es
        \\movq wors_user_saved_stack(%%rip), %%rsp
        \\jmp *wors_user_saved_ip(%%rip)
        ::: .{ .memory = true });
}

export fn wors_user_syscall(number: usize, address: usize, length: usize) callconv(std.os.uefi.cc) isize {
    switch (number) {
        1 => {
            var buffer: [256]u8 = undefined;
            if (length > buffer.len) return -22; // EINVAL
            if (length == 0) return 0;
            if (address < code_address or address >= user_address_end or length > user_address_end - address)
                return -14; // EFAULT
            const pages = active_pages orelse return -14;
            var copied: usize = 0;
            while (copied < length) {
                const offset = address - code_address + copied;
                const mapping = pages[offset / page_size];
                if (mapping & user_readonly != user_readonly) return -14;
                const physical: [*]const u8 = @ptrFromInt(mapping & 0x000f_ffff_ffff_f000);
                const within_page = offset % page_size;
                const amount = @min(length - copied, page_size - within_page);
                @memcpy(buffer[copied..][0..amount], physical[within_page..][0..amount]);
                copied += amount;
            }
            console(buffer[0..length]);
            return @intCast(length);
        },
        2 => return @intCast(timer.ticks() * 10),
        else => return -38, // ENOSYS
    }
}

fn userSyscall() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 8(%%rsp)
        \\jne 2f
        \\test %%rax, %%rax
        \\jnz 1f
        \\mov %%rdi, %%rax
        \\jmp wors_user_resume
        \\1:
        \\pushq %%rcx
        \\pushq %%rdx
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        // Microsoft x64 shadow space, volatile vector registers, and alignment.
        \\subq $136, %%rsp
        \\movdqu %%xmm0, 32(%%rsp)
        \\movdqu %%xmm1, 48(%%rsp)
        \\movdqu %%xmm2, 64(%%rsp)
        \\movdqu %%xmm3, 80(%%rsp)
        \\movdqu %%xmm4, 96(%%rsp)
        \\movdqu %%xmm5, 112(%%rsp)
        \\cld
        \\mov %%rax, %%rcx
        \\mov %%rdi, %%rdx
        \\mov %%rsi, %%r8
        \\call wors_user_syscall
        \\movdqu 32(%%rsp), %%xmm0
        \\movdqu 48(%%rsp), %%xmm1
        \\movdqu 64(%%rsp), %%xmm2
        \\movdqu 80(%%rsp), %%xmm3
        \\movdqu 96(%%rsp), %%xmm4
        \\movdqu 112(%%rsp), %%xmm5
        \\addq $136, %%rsp
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdx
        \\popq %%rcx
        \\iretq
        \\2: ud2
        :
        : [user_cs] "i" (cpu.user_code_selector),
        : .{ .memory = true });
}

fn supervisorFault() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 16(%%rsp)
        \\jne 1f
        \\mov %%cr2, %%rcx
        \\cmp %%rdx, %%rcx
        \\jne 1f
        \\cmpq $5, (%%rsp)
        \\jne 1f
        \\mov $5, %%eax
        \\jmp wors_user_resume
        \\1: ud2
        :
        : [user_cs] "i" (cpu.user_code_selector),
        : .{ .memory = true });
}

fn enter(entry: usize, probe_address: usize) usize {
    // Only trusted boot fixtures run here and follow the trampoline's register contract.
    return asm volatile (
        \\pushfq
        \\cli
        \\movq %%rsp, wors_user_saved_stack(%%rip)
        \\leaq 1f(%%rip), %%rcx
        \\movq %%rcx, wors_user_saved_ip(%%rip)
        \\pushq %[user_ss]
        \\pushq %[stack]
        \\pushq $0x202
        \\pushq %[user_cs]
        \\pushq %[entry]
        \\iretq
        \\1: popfq
        : [result] "={rax}" (-> usize),
        : [user_ss] "i" (cpu.user_data_selector),
          [stack] "r" (@as(usize, stack_top)),
          [user_cs] "i" (cpu.user_code_selector),
          [entry] "r" (entry),
          [address] "{rdx}" (probe_address),
        : .{ .rcx = true, .rdi = true, .rsi = true, .r11 = true, .memory = true });
}

fn flush(cr3: usize) void {
    asm volatile ("mov %[base], %%cr3"
        :
        : [base] "r" (cr3),
        : .{ .memory = true });
}

pub fn verify(frames: *memory.Frames, log: *const fn ([]const u8) void) !void {
    const allocator = frames.allocator();
    const pages = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), (4 + image_pages) * page_size);
    defer allocator.free(pages);
    @memset(pages, 0);
    const tables: *[3][512]u64 = @ptrCast(pages.ptr);
    const image = pages[3 * page_size ..][0 .. image_pages * page_size];
    const code = image[0..page_size];
    const stack = pages[(3 + image_pages) * page_size ..];
    tables[0][0] = @intFromPtr(&tables[1]) | user_writable;
    tables[1][0] = @intFromPtr(&tables[2]) | user_writable;
    tables[2][0] = @intFromPtr(code.ptr) | user_readonly;
    tables[2][stack_index] = @intFromPtr(stack.ptr) | user_writable;

    const cr3 = asm volatile ("mov %%cr3, %[out]"
        : [out] "=r" (-> usize),
    );
    const root: *[512]u64 = @ptrFromInt(cr3 & ~@as(usize, page_size - 1));
    if (root[1] != 0) return error.UserProofSlotInUse;
    root[1] = @intFromPtr(&tables[0]) | user_writable;
    defer {
        root[1] = 0;
        flush(cr3);
    }

    const gates = timer.installUserProofGates(&userSyscall, &supervisorFault);
    defer gates.restore();
    active_pages = &tables[2];
    defer active_pages = null;
    console = log;

    // push $42; pop %rdi; xor %eax,%eax; int $0x80; ud2
    @memcpy(code[0..9], &[_]u8{ 0x6a, 42, 0x5f, 0x31, 0xc0, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    if (enter(code_address, 0) != 42) return error.UserProofExitFailed;

    // mov (%rdx),%rax; exit(0); ud2. The physical alias of the same
    // code page is supervisor-only, even though its high alias is readable.
    @memcpy(code[0..11], &[_]u8{ 0x48, 0x8b, 0x02, 0x31, 0xff, 0x31, 0xc0, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    if (enter(code_address, @intFromPtr(code.ptr)) != 5) return error.UserProofProtectionFailed;

    tables[2][0] = 0;
    @memset(image, 0);
    const entry = try elf.load(demo, code_address, image, tables[2][0..image_pages]);
    flush(cr3);
    if (enter(entry, @intFromPtr(code.ptr)) != 42) return error.UserElfExitFailed;
}
