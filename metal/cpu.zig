const std = @import("std");
const memory = @import("memory.zig");

const page_mask: u64 = memory.page_size - 1;
const large_page_size = 2 * 1024 * 1024;
const present_writable: u64 = 0x03;
const large_page: u64 = 0x80;
const uncached: u64 = 0x18;

// The kernel starts with just ring-0 code and data segments. The accessed
// bits are already set so the processor can load them from read-only memory.
const gdt align(8) = [_]u64{ 0, 0x00af_9b00_0000_ffff, 0x00cf_9300_0000_ffff };

pub fn loadSegments() !void {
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
