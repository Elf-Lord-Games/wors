const std = @import("std");
const memory = @import("memory.zig");

const page_mask: u64 = memory.page_size - 1;
const large_page_size = 2 * 1024 * 1024;
const present_writable: u64 = 0x03;
const large_page: u64 = 0x80;
const uncached: u64 = 0x18;
pub const no_execute: u64 = 1 << 63;
pub const user_data_selector = 0x2b;
pub const user_code_selector = 0x33;

pub fn hasHardwareRandom() bool {
    const features = asm volatile (
        \\mov $1, %%eax
        \\cpuid
        : [features] "={ecx}" (-> u32),
        :
        : .{ .rax = true, .rbx = true, .rdx = true });
    return features & (1 << 30) != 0;
}

pub fn fillHardwareRandom(output: []u8) !void {
    if (!hasHardwareRandom()) return error.Unavailable;
    var offset: usize = 0;
    while (offset < output.len) {
        var word: u64 = undefined;
        var ready: u8 = 0;
        for (0..10) |_| {
            asm volatile (
                \\rdrand %[word]
                \\setc %[ready]
                : [word] "=r" (word),
                  [ready] "=q" (ready),
                :
                : .{ .cc = true });
            if (ready != 0) break;
        } else return error.RetryLimit;
        const count = @min(@sizeOf(u64), output.len - offset);
        @memcpy(output[offset..][0..count], std.mem.asBytes(&word)[0..count]);
        offset += count;
    }
}

// Slots 3 and 4 hold the task-state segment descriptor.
var gdt: [7]u64 align(8) = .{
    0,                     0x00af_9b00_0000_ffff, 0x00cf_9300_0000_ffff, 0, 0,
    0x00cf_f300_0000_ffff, 0x00af_fb00_0000_ffff,
};
var task_state: [104]u8 align(16) = @splat(0);
var interrupt_stack: [4096]u8 align(16) = undefined;
var syscall_stack: [16 * 1024]u8 align(16) = undefined;

pub fn enableNoExecute() !void {
    const last_extended = asm volatile (
        \\mov $0x80000000, %%eax
        \\cpuid
        : [value] "={eax}" (-> u32),
        :
        : .{ .rbx = true, .rcx = true, .rdx = true });
    if (last_extended < 0x80000001) return error.NoExecuteUnavailable;
    const features = asm volatile (
        \\mov $0x80000001, %%eax
        \\cpuid
        : [value] "={edx}" (-> u32),
        :
        : .{ .rax = true, .rbx = true, .rcx = true });
    if (features & (1 << 20) == 0) return error.NoExecuteUnavailable;

    // Set EFER.NXE without changing the other long-mode flags.
    asm volatile (
        \\mov $0xc0000080, %%ecx
        \\rdmsr
        \\orl $0x800, %%eax
        \\wrmsr
        ::: .{ .rax = true, .rcx = true, .rdx = true, .memory = true });
}

pub fn loadSegments() !void {
    // RSP0 is used for calls from ring 3. IRQs use IST1 independently.
    std.mem.writeInt(u64, task_state[4..12], @intFromPtr(&syscall_stack) + syscall_stack.len, .little);
    // IST1 protects the interrupted code's stack, including the SysV red zone.
    std.mem.writeInt(u64, task_state[36..44], @intFromPtr(&interrupt_stack) + interrupt_stack.len, .little);
    std.mem.writeInt(u16, task_state[102..104], task_state.len, .little);
    const base: u64 = @intFromPtr(&task_state);
    gdt[3] = (task_state.len - 1) | ((base & 0x00ff_ffff) << 16) |
        (0x89 << 40) | ((base & 0xff00_0000) << 32);
    gdt[4] = base >> 32;
    var descriptor: [10]u8 = undefined;
    std.mem.writeInt(u16, descriptor[0..2], @sizeOf(@TypeOf(gdt)) - 1, .little);
    std.mem.writeInt(u64, descriptor[2..10], @intFromPtr(&gdt), .little);
    asm volatile (
        \\lgdt (%[descriptor])
        \\pushq $0x08
        \\leaq 1f(%%rip), %%rax
        \\pushq %%rax
        \\lretq
        \\1:
        \\movw $0x10, %%ax
        \\movw %%ax, %%ss
        \\movw %%ax, %%ds
        \\movw %%ax, %%es
        \\movw $0x18, %%ax
        \\ltr %%ax
        :
        : [descriptor] "r" (&descriptor),
        : .{ .rax = true, .memory = true });
    const selector = asm volatile ("mov %%cs, %[selector]"
        : [selector] "=r" (-> u16),
    );
    if (selector != 0x08) return error.WrongCodeSegment;
}

fn allocateTable(frames: *memory.Frames) !*[512]u64 {
    const address = try frames.acquire();
    const table: *[512]u64 = @ptrFromInt(address);
    @memset(table, 0);
    return table;
}

/// Install bootstrap identity mappings for the x86-64 QEMU target. Keep the
/// first page unmapped and mark the PCI hole and framebuffer as uncached.
pub fn loadPageTables(frames: *memory.Frames, framebuffer_start: u64, framebuffer_size: usize) !void {
    const cr4 = asm volatile ("mov %%cr4, %[value]"
        : [value] "=r" (-> u64),
    );
    if (cr4 & (1 << 12) != 0) return error.FiveLevelPagingUnsupported;
    const framebuffer_end = std.math.add(u64, framebuffer_start, framebuffer_size) catch return error.InvalidFramebuffer;
    if (framebuffer_end > 0x1_0000_0000) return error.InvalidFramebuffer;

    const root = try allocateTable(frames);
    const pointers = try allocateTable(frames);
    root[0] = @intFromPtr(pointers) | present_writable;
    for (0..4) |region| {
        const directory = try allocateTable(frames);
        pointers[region] = @intFromPtr(directory) | present_writable;
        for (directory, 0..) |*entry, index| {
            const address: u64 = (region * 512 + index) * large_page_size;
            const is_mmio = address >= 0xc000_0000 or
                (address < framebuffer_end and address + large_page_size > framebuffer_start);
            const cache_flags = if (is_mmio) uncached else 0;
            entry.* = address | present_writable | large_page | cache_flags;
        }
        if (region == 0) {
            const low = try allocateTable(frames);
            directory[0] = @intFromPtr(low) | present_writable;
            for (low[1..], 1..) |*entry, index| {
                const address: u64 = index * memory.page_size;
                const is_mmio = (address >= 0xa0000 and address < 0x100000) or
                    (address < framebuffer_end and address + memory.page_size > framebuffer_start);
                const cache_flags = if (is_mmio) uncached else 0;
                entry.* = address | present_writable | cache_flags;
            }
        }
    }

    const root_address = @intFromPtr(root);
    // Disable global translations so firmware TLB entries cannot survive CR3.
    asm volatile (
        \\mov %[cr4], %%cr4
        \\mov %[root], %%cr3
        :
        : [cr4] "r" (cr4 & ~@as(u64, 1 << 7)),
          [root] "r" (root_address),
        : .{ .memory = true });
    const current = asm volatile ("mov %%cr3, %[root]"
        : [root] "=r" (-> u64),
    );
    if (current & ~page_mask != root_address) return error.WrongPageTable;
}
