const std = @import("std");
const memory = @import("memory.zig");

const alignment = 16;
const Block = extern struct { capacity: usize, used: usize };

pub const Heap = struct {
    region: []align(alignment) u8,

    pub fn init(region: []align(alignment) u8) Heap {
        const heap: Heap = .{ .region = region };
        heap.first().* = .{ .capacity = std.mem.alignBackward(usize, region.len, alignment) - @sizeOf(Block), .used = 0 };
        return heap;
    }

    fn first(self: Heap) *Block {
        return @ptrCast(self.region.ptr);
    }

    fn next(self: Heap, block: *Block) ?*Block {
        const address = @intFromPtr(block) + @sizeOf(Block) + block.capacity;
        const end = @intFromPtr(self.region.ptr) + std.mem.alignBackward(usize, self.region.len, alignment);
        return if (address < end) @ptrFromInt(address) else null;
    }

    fn header(ptr: [*]align(alignment) u8) *Block {
        return @ptrFromInt(@intFromPtr(ptr) - @sizeOf(Block));
    }

    fn payload(block: *Block) [*]align(alignment) u8 {
        return @ptrFromInt(@intFromPtr(block) + @sizeOf(Block));
    }

    fn mergeFreeNeighbors(self: Heap, block: *Block) void {
        while (self.next(block)) |neighbor| {
            if (neighbor.used != 0) break;
            block.capacity += @sizeOf(Block) + neighbor.capacity;
        }
    }

    fn setSize(block: *Block, size: usize, rounded: usize) void {
        if (block.capacity - rounded >= @sizeOf(Block) + alignment) {
            const rest: *Block = @ptrFromInt(@intFromPtr(payload(block)) + rounded);
            rest.* = .{ .capacity = block.capacity - rounded - @sizeOf(Block), .used = 0 };
            block.capacity = rounded;
        }
        block.used = size;
    }

    pub fn allocate(self: Heap, amount: usize) ?[*]align(alignment) u8 {
        const size = @max(1, amount);
        if (size > self.region.len - @sizeOf(Block)) return null;
        const rounded = std.mem.alignForward(usize, size, alignment);
        var current: ?*Block = self.first();
        while (current) |block| : (current = self.next(block)) {
            if (block.used != 0) continue;
            self.mergeFreeNeighbors(block);
            if (block.capacity < rounded) continue;
            setSize(block, size, rounded);
            return payload(block);
        }
        return null;
    }

    pub fn reallocate(self: Heap, ptr: ?[*]align(alignment) u8, size: usize) ?[*]align(alignment) u8 {
        const old = ptr orelse return self.allocate(size);
        if (size == 0) {
            self.release(old);
            return null;
        }
        if (size > self.region.len - @sizeOf(Block)) return null;
        const block = header(old);
        const rounded = std.mem.alignForward(usize, size, alignment);
        if (rounded > block.capacity) self.mergeFreeNeighbors(block);
        if (rounded <= block.capacity) {
            setSize(block, size, rounded);
            return old;
        }

        const replacement = self.allocate(size) orelse return null;
        @memcpy(replacement[0..block.used], old[0..block.used]);
        self.release(old);
        return replacement;
    }

    pub fn release(self: Heap, ptr: ?[*]align(alignment) u8) void {
        const allocated = ptr orelse return;
        const block = header(allocated);
        std.debug.assert(block.used != 0);
        block.used = 0;
        self.mergeFreeNeighbors(block);
    }

    pub fn usableSize(ptr: ?[*]align(alignment) u8) usize {
        const allocated = ptr orelse return 0;
        return header(allocated).capacity;
    }
};

pub fn start(frames: *memory.Frames) !Heap {
    return allocateArena(frames, 4 * 1024 * 1024);
}

pub fn allocateArena(frames: *memory.Frames, size: usize) !Heap {
    const arena = try frames.allocator().alignedAlloc(u8, .fromByteUnits(alignment), size);
    return .init(arena);
}

pub fn check(heap: Heap) !void {
    var small = heap.allocate(31) orelse return error.OutOfMemory;
    defer heap.release(small);
    @memset(small[0..31], 0xa5);
    const other = heap.allocate(31) orelse return error.OutOfMemory;
    defer heap.release(other);
    @memset(other[0..31], 0x5a);
    small = heap.reallocate(small, memory.page_size + 17) orelse return error.OutOfMemory;
    for (small[0..31]) |byte| if (byte != 0xa5) return error.HeapReallocationFailed;
    for (other[0..31]) |byte| if (byte != 0x5a) return error.HeapBuffersOverlap;
    if (@intFromPtr(small) % alignment != 0) return error.HeapAlignmentFailed;
}

test "heap moves allocations, preserves failed realloc, and coalesces freed blocks" {
    var region: [256]u8 align(alignment) = undefined;
    const heap = Heap.init(&region);
    const a = heap.allocate(17).?;
    const b = heap.allocate(17).?;
    @memset(a[0..17], 0xa5);
    const moved = heap.reallocate(a, 64).?;
    try std.testing.expect(moved != a);
    try std.testing.expectEqual(@as(u8, 0xa5), moved[16]);
    try std.testing.expect(heap.reallocate(moved, 225) == null);
    try std.testing.expectEqual(@as(u8, 0xa5), moved[16]);
    heap.release(b);
    heap.release(moved);
    try std.testing.expect(heap.allocate(240) == a);
}
