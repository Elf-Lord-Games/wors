const std = @import("std");
const page_size = @import("memory.zig").page_size;
const no_execute = @import("cpu.zig").no_execute;

pub const page_count = 2048;
const user_writable = 0x07;
const address_mask = 0x000f_ffff_ffff_f000;

pub const Heap = struct {
    allocator: std.mem.Allocator,
    base: usize,
    entries: *[page_count]u64,
    runs: [page_count]u16 = @splat(0),

    pub fn allocate(self: *Heap, size: usize) !usize {
        if (size == 0 or size > page_count * page_size) return error.InvalidSize;
        const pages = std.mem.alignForward(usize, size, page_size) / page_size;
        var free: usize = 0;
        for (self.entries, 0..) |entry, index| {
            free = if (entry == 0) free + 1 else 0;
            if (free != pages) continue;
            const start = index + 1 - pages;
            const memory = try self.allocator.alignedAlloc(u8, .fromByteUnits(page_size), pages * page_size);
            @memset(memory, 0);
            for (self.entries[start..][0..pages], 0..) |*mapping, offset| {
                mapping.* = @intFromPtr(memory.ptr + offset * page_size) | user_writable | no_execute;
            }
            self.runs[start] = @intCast(pages);
            return self.base + start * page_size;
        }
        return error.OutOfMemory;
    }

    pub fn release(self: *Heap, address: usize) !void {
        if (address < self.base or address - self.base >= page_count * page_size or address % page_size != 0)
            return error.InvalidAddress;
        const index = (address - self.base) / page_size;
        const pages: usize = self.runs[index];
        if (pages == 0) return error.InvalidAddress;
        const memory: [*]align(page_size) u8 = @ptrFromInt(self.entries[index] & address_mask);
        @memset(self.entries[index..][0..pages], 0);
        self.runs[index] = 0;
        self.allocator.free(memory[0 .. pages * page_size]);
    }

    pub fn deinit(self: *Heap) void {
        for (self.runs, 0..) |run, index| {
            if (run != 0) self.release(self.base + index * page_size) catch unreachable;
        }
    }
};
