const std = @import("std");
const page_size = @import("memory.zig").page_size;
const no_execute = @import("cpu.zig").no_execute;
const SharedPool = @import("user-shared.zig").Pool;

pub const page_count = 512 * 1024; // 2 GiB of process-local virtual mappings.
const address_mask = 0x000f_ffff_ffff_f000;
const reserved = 1 << 9;
const pending = 1 << 10;
const shared = 1 << 11;
const demand = @as(u64, 1) << 52; // Software bit in x86-64 page-table entries.
const present_user = 5;
const writable = 2;
const read_bit = 1;
const write_bit = 2;
const execute_bit = 4;

pub const Mappings = struct {
    allocator: std.mem.Allocator,
    base: usize,
    entries: *[page_count]u64,
    shared_pool: ?*SharedPool = null,

    fn pageCount(length: usize) !usize {
        if (length == 0 or length > page_count * page_size) return error.InvalidMapping;
        return std.math.divCeil(usize, length, page_size) catch unreachable;
    }

    fn range(self: Mappings, address: usize, count: usize) ![]u64 {
        if (address < self.base or address % page_size != 0) return error.InvalidMapping;
        const index = (address - self.base) / page_size;
        if (index > self.entries.len - count) return error.InvalidMapping;
        return self.entries[index..][0..count];
    }

    fn permissions(protection: usize) !u64 {
        if (protection & ~@as(usize, read_bit | write_bit | execute_bit) != 0) return error.InvalidMapping;
        if (protection & (write_bit | execute_bit) == write_bit | execute_bit) return error.PermissionDenied;
        if (protection == 0) return reserved;
        return present_user | (if (protection & write_bit != 0) writable else @as(u64, 0)) |
            (if (protection & execute_bit == 0) no_execute else @as(u64, 0));
    }

    fn allocateBacking(self: Mappings, entries: []u64) !void {
        errdefer for (entries) |*entry| {
            if (entry.* & pending != 0) {
                self.freeBacking(entry.*);
                entry.* = reserved;
            }
        };
        for (entries) |*entry| {
            if (entry.* != reserved) continue;
            const page = try self.allocator.alignedAlloc(u8, .fromByteUnits(page_size), page_size);
            @memset(page, 0);
            entry.* = @intFromPtr(page.ptr) | reserved | pending;
        }
    }

    fn freeBacking(self: Mappings, entry: u64) void {
        const physical = entry & address_mask;
        if (physical == 0) return;
        if (entry & shared != 0) {
            self.shared_pool.?.releasePage(@intCast(physical));
            return;
        }
        const page: [*]align(page_size) u8 = @ptrFromInt(physical);
        const bytes: []align(page_size) u8 = page[0..page_size];
        self.allocator.free(bytes);
    }

    fn apply(self: Mappings, entries: []u64, flags: u64) !void {
        if (flags != reserved) try self.allocateBacking(entries);
        for (entries) |*entry| {
            const backing = entry.* & address_mask;
            const lazy = entry.* & demand;
            const permissions_bits = if (lazy != 0 and backing == 0) flags & ~@as(u64, 1) else flags;
            entry.* = backing | (entry.* & shared) | lazy | permissions_bits;
        }
    }

    fn available(self: Mappings, count: usize) !usize {
        var free: usize = 0;
        for (self.entries, 0..) |entry, index| {
            free = if (entry == 0) free + 1 else 0;
            if (free == count) return index + 1 - count;
        }
        return error.OutOfMemory;
    }

    pub fn map(self: Mappings, hint: usize, length: usize, protection: usize, lazy: bool) !usize {
        const count = try pageCount(length);
        const flags = try permissions(protection);
        const hinted = if (hint == 0) null else self.range(hint, count) catch null;
        const address = if (hinted != null and std.mem.allEqual(u64, hinted.?, 0))
            hint
        else
            self.base + (try self.available(count)) * page_size;
        const entries = try self.range(address, count);
        @memset(entries, reserved | (if (lazy) demand else @as(u64, 0)));
        errdefer @memset(entries, 0);
        try self.apply(entries, flags);
        return address;
    }

    pub fn fault(self: Mappings, address: usize, writing: bool, executing: bool) bool {
        if (address < self.base) return false;
        const index = (address - self.base) / page_size;
        if (index >= self.entries.len) return false;
        const entry = &self.entries[index];
        if (entry.* & demand == 0 or entry.* & address_mask != 0 or entry.* & 4 == 0) return false;
        if (writing and entry.* & writable == 0) return false;
        if (executing and entry.* & no_execute != 0) return false;
        const page = self.allocator.alignedAlloc(u8, .fromByteUnits(page_size), page_size) catch return false;
        @memset(page, 0);
        entry.* |= @intFromPtr(page.ptr) | 1;
        return true;
    }

    pub fn mapShared(self: Mappings, hint: usize, length: usize, protection: usize, object: usize, offset: usize) !usize {
        if (offset % page_size != 0 or protection & execute_bit != 0) return error.PermissionDenied;
        const pool = self.shared_pool orelse return error.InvalidMapping;
        const count = try pageCount(length);
        const flags = try permissions(protection);
        const backing = pool.range(object, offset, count * page_size) catch return error.InvalidMapping;
        const hinted = if (hint == 0) null else self.range(hint, count) catch null;
        const address = if (hinted != null and std.mem.allEqual(u64, hinted.?, 0)) hint else self.base + (try self.available(count)) * page_size;
        const entries = try self.range(address, count);
        pool.retain(object, count);
        for (entries, 0..) |*entry, index| {
            entry.* = (@intFromPtr(backing.ptr) + index * page_size) | shared | flags;
        }
        return address;
    }

    pub fn protect(self: Mappings, address: usize, length: usize, protection: usize) !void {
        if (length == 0) return;
        const entries = try self.range(address, try pageCount(length));
        if (std.mem.indexOfScalar(u64, entries, 0) != null) return error.OutOfMemory;
        if (protection & execute_bit != 0) {
            for (entries) |entry| if (entry & shared != 0) return error.PermissionDenied;
        }
        try self.apply(entries, try permissions(protection));
    }

    pub fn advise(self: Mappings, address: usize, length: usize, discard: bool) !void {
        if (length == 0) return;
        const entries = try self.range(address, try pageCount(length));
        if (std.mem.indexOfScalar(u64, entries, 0) != null) return error.OutOfMemory;
        if (!discard) return;
        for (entries) |*entry| {
            const physical = entry.* & address_mask;
            if (physical == 0 or entry.* & shared != 0) continue;
            if (entry.* & demand != 0) {
                self.freeBacking(entry.*);
                entry.* &= ~(address_mask | @as(u64, 1));
                continue;
            }
            const bytes: [*]u8 = @ptrFromInt(physical);
            @memset(bytes[0..page_size], 0);
        }
    }

    fn clear(self: Mappings, entries: []u64) void {
        for (entries) |*entry| {
            self.freeBacking(entry.*);
            entry.* = 0;
        }
    }

    pub fn unmap(self: Mappings, address: usize, length: usize) !void {
        self.clear(try self.range(address, try pageCount(length)));
    }

    pub fn deinit(self: Mappings) void {
        self.clear(self.entries);
    }
};
