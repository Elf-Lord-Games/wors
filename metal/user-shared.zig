const std = @import("std");
const page_size = @import("memory.zig").page_size;

const Object = struct {
    allocator: std.mem.Allocator,
    bytes: []align(page_size) u8,
    size: usize,
    references: usize = 1,
};

pub const Pool = struct {
    objects: [32]?Object = @splat(null),

    pub fn create(self: *Pool, allocator: std.mem.Allocator, logical_size: usize) !usize {
        if (logical_size == 0 or logical_size > 64 * 1024 * 1024) return error.InvalidSize;
        for (&self.objects, 0..) |*slot, index| {
            if (slot.* != null) continue;
            const length = std.mem.alignForward(usize, logical_size, page_size);
            const bytes = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), length);
            @memset(bytes, 0);
            slot.* = .{ .allocator = allocator, .bytes = bytes, .size = logical_size };
            return index;
        }
        return error.ObjectLimit;
    }

    pub fn retain(self: *Pool, index: usize, count: usize) void {
        self.objects[index].?.references += count;
    }

    pub fn release(self: *Pool, index: usize) void {
        const object = &self.objects[index].?;
        object.references -= 1;
        if (object.references == 0) {
            object.allocator.free(object.bytes);
            self.objects[index] = null;
        }
    }

    pub fn releasePage(self: *Pool, physical: usize) void {
        for (&self.objects, 0..) |*slot, index| {
            const object = if (slot.*) |*entry| entry else continue;
            const start = @intFromPtr(object.bytes.ptr);
            if (physical >= start and physical - start < object.bytes.len) {
                self.release(index);
                return;
            }
        }
        unreachable;
    }

    pub fn range(self: *const Pool, index: usize, offset: usize, length: usize) ![]u8 {
        const object = &self.objects[index].?;
        if (offset > object.bytes.len or length > object.bytes.len - offset) return error.InvalidSize;
        return object.bytes[offset..][0..length];
    }

    pub fn size(self: *const Pool, index: usize) usize {
        return self.objects[index].?.size;
    }
};

test "shared backing survives descriptor close until the last mapped page is released" {
    var pool: Pool = .{};
    const id = try pool.create(std.testing.allocator, page_size + 1);
    const bytes = try pool.range(id, 0, page_size * 2);
    bytes[page_size] = 42;
    pool.retain(id, 2);
    pool.release(id);
    try std.testing.expectEqual(@as(u8, 42), (try pool.range(id, page_size, 1))[0]);
    pool.releasePage(@intFromPtr(bytes.ptr));
    pool.releasePage(@intFromPtr(bytes.ptr) + page_size);
    try std.testing.expectEqual(@as(?Object, null), pool.objects[id]);
}
