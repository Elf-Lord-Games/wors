const cpu = @import("cpu.zig");
const memory = @import("memory.zig");
const timer = @import("timer.zig");

const page_size = memory.page_size;
const code_address = 1 << 39; // PML4 slot 1, above the kernel's identity map.
const stack_top = code_address + 2 * page_size;
const user_readonly: u64 = 0x05; // Present and user-accessible.
const user_writable: u64 = user_readonly | 0x02;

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

fn userExit() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 8(%%rsp)
        \\jne 1f
        \\jmp wors_user_resume
        \\1: ud2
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

fn enter(probe_address: usize) usize {
    // Only the two built-in probes run here. Neither can leave background work
    // behind or clobber kernel registers other than the declared scratch state.
    return asm volatile (
        \\pushfq
        \\cli
        \\movq %%rsp, wors_user_saved_stack(%%rip)
        \\leaq 1f(%%rip), %%rcx
        \\movq %%rcx, wors_user_saved_ip(%%rip)
        \\pushq %[user_ss]
        \\pushq %[stack]
        \\pushq $2
        \\pushq %[user_cs]
        \\pushq %[entry]
        \\iretq
        \\1: popfq
        : [result] "={rax}" (-> usize),
        : [user_ss] "i" (cpu.user_data_selector),
          [stack] "r" (@as(usize, stack_top)),
          [user_cs] "i" (cpu.user_code_selector),
          [entry] "r" (@as(usize, code_address)),
          [address] "{rdx}" (probe_address),
        : .{ .rcx = true, .memory = true });
}

pub fn verify(frames: *memory.Frames) !void {
    const allocator = frames.allocator();
    const pages = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), 5 * page_size);
    defer allocator.free(pages);
    @memset(pages, 0);
    const tables: *[3][512]u64 = @ptrCast(pages.ptr);
    const code = pages[3 * page_size ..][0..page_size];
    const stack = pages[4 * page_size ..][0..page_size];
    tables[0][0] = @intFromPtr(&tables[1]) | user_writable;
    tables[1][0] = @intFromPtr(&tables[2]) | user_writable;
    tables[2][0] = @intFromPtr(code.ptr) | user_readonly;
    tables[2][1] = @intFromPtr(stack.ptr) | user_writable;

    const cr3 = asm volatile ("mov %%cr3, %[out]"
        : [out] "=r" (-> usize),
    );
    const root: *[512]u64 = @ptrFromInt(cr3 & ~@as(usize, page_size - 1));
    if (root[1] != 0) return error.UserProofSlotInUse;
    root[1] = @intFromPtr(&tables[0]) | user_writable;
    defer {
        root[1] = 0;
        asm volatile ("mov %[base], %%cr3"
            :
            : [base] "r" (cr3),
            : .{ .memory = true });
    }

    const gates = timer.installUserProofGates(&userExit, &supervisorFault);
    defer gates.restore();

    // push $42; pop %rax; int $0x80; ud2
    @memcpy(code[0..7], &[_]u8{ 0x6a, 42, 0x58, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    if (enter(0) != 42) return error.UserProofExitFailed;

    // mov (%rdx),%rax; int $0x80; ud2. The physical alias of the same
    // code page is supervisor-only, even though its high alias is readable.
    @memcpy(code[0..7], &[_]u8{ 0x48, 0x8b, 0x02, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    if (enter(@intFromPtr(code.ptr)) != 5) return error.UserProofProtectionFailed;
}
