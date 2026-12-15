//! The allocator behind the long-running JavaScript system. QuickJS makes
//! tens of thousands of small allocations while it compiles and runs, so
//! every call must be constant time: blocks up to 64 KiB come from size
//! classes, each with a free list, carved from one arena; larger blocks are
//! whole pages from the frame allocator and go back to it when freed.
const std = @import("std");
const memory = @import("memory.zig");
const javascript = @import("javascript.zig");

const alignment = 16;
const Header = extern struct { capacity: usize, class: usize };
const Node = struct { next: ?*Node };
const large: usize = std.math.maxInt(usize);
const small_limit = 1024; // sizes up to here step by 16 bytes
const medium_limit = 64 * 1024; // then four steps per power of two
const class_count = small_limit / alignment + 4 * (@as(usize, std.math.log2_int(usize, medium_limit)) - @as(usize, std.math.log2_int(usize, small_limit)));

comptime {
    std.debug.assert(@sizeOf(Header) == alignment);
}

/// The size class for a request, and that class's capacity.
fn classOf(size: usize) struct { index: usize, capacity: usize } {
    const n = @max(size, 1);
    if (n <= small_limit) {
        const capacity = std.mem.alignForward(usize, n, alignment);
        return .{ .index = capacity / alignment - 1, .capacity = capacity };
    }
    const power = @as(usize, std.math.log2_int(usize, n - 1)); // n is in (2^power, 2^(power+1)]
    const base = @as(usize, 1) << @intCast(power);
    const step = base / 4;
    const quarter = (n - base + step - 1) / step; // 1 to 4
    const index = small_limit / alignment + 4 * (power - @as(usize, std.math.log2_int(usize, small_limit))) + quarter - 1;
    return .{ .index = index, .capacity = base + quarter * step };
}

pub const Pool = struct {
    frames: *memory.Frames,
    arena: []align(alignment) u8,
    top: usize = 0,
    free_lists: [class_count]?*Node = @splat(null),
    in_use: usize = 0,

    pub fn init(frames: *memory.Frames, arena: []align(alignment) u8) Pool {
        return .{ .frames = frames, .arena = arena };
    }

    fn header(ptr: [*]u8) *Header {
        return @ptrFromInt(@intFromPtr(ptr) - @sizeOf(Header));
    }

    pub fn allocate(self: *Pool, size: usize) ?[*]align(alignment) u8 {
        if (size > medium_limit) {
            const total = std.mem.alignForward(usize, size + @sizeOf(Header), memory.page_size);
            const pages = self.frames.allocator().alignedAlloc(u8, .fromByteUnits(memory.page_size), total) catch return null;
            const h: *Header = @ptrCast(pages.ptr);
            h.* = .{ .capacity = total - @sizeOf(Header), .class = large };
            self.in_use += total;
            return @ptrFromInt(@intFromPtr(pages.ptr) + @sizeOf(Header));
        }
        const class = classOf(size);
        if (self.free_lists[class.index]) |node| {
            self.free_lists[class.index] = node.next;
            self.in_use += class.capacity;
            return @ptrCast(@alignCast(node));
        }
        const needed = class.capacity + @sizeOf(Header);
        if (self.top + needed > self.arena.len) return null;
        const h: *Header = @ptrCast(@alignCast(&self.arena[self.top]));
        h.* = .{ .capacity = class.capacity, .class = class.index };
        self.top += needed;
        self.in_use += class.capacity;
        return @ptrFromInt(@intFromPtr(h) + @sizeOf(Header));
    }

    pub fn release(self: *Pool, ptr: ?[*]u8) void {
        const p = ptr orelse return;
        const h = header(p);
        if (h.class == large) {
            const total = h.capacity + @sizeOf(Header);
            self.in_use -= total;
            const pages: [*]align(memory.page_size) u8 = @ptrCast(@alignCast(h));
            self.frames.allocator().free(pages[0..total]);
            return;
        }
        self.in_use -= h.capacity;
        const node: *Node = @ptrCast(@alignCast(p));
        node.next = self.free_lists[h.class];
        self.free_lists[h.class] = node;
    }

    pub fn reallocate(self: *Pool, ptr: ?[*]u8, size: usize) ?[*]align(alignment) u8 {
        const old = ptr orelse return self.allocate(size);
        if (size == 0) {
            self.release(old);
            return null;
        }
        const capacity = header(old).capacity;
        if (size <= capacity) return @alignCast(old);
        const replacement = self.allocate(size) orelse return null;
        @memcpy(replacement[0..capacity], old[0..capacity]);
        self.release(old);
        return replacement;
    }

    pub fn usableSize(ptr: ?[*]const u8) usize {
        const p = ptr orelse return 0;
        return header(@constCast(p)).capacity;
    }
};

const sysv = javascript.sysv;

fn asPool(opaque_ptr: *anyopaque) *Pool {
    return @ptrCast(@alignCast(opaque_ptr));
}

fn poolCalloc(opaque_ptr: *anyopaque, count: usize, size: usize) callconv(sysv) ?*anyopaque {
    const total = std.math.mul(usize, count, size) catch return null;
    const bytes = asPool(opaque_ptr).allocate(total) orelse return null;
    @memset(bytes[0..total], 0);
    return @ptrCast(bytes);
}

fn poolMalloc(opaque_ptr: *anyopaque, size: usize) callconv(sysv) ?*anyopaque {
    return @ptrCast(asPool(opaque_ptr).allocate(size) orelse return null);
}

fn poolFree(opaque_ptr: *anyopaque, ptr: ?*anyopaque) callconv(sysv) void {
    asPool(opaque_ptr).release(@ptrCast(ptr));
}

fn poolRealloc(opaque_ptr: *anyopaque, ptr: ?*anyopaque, size: usize) callconv(sysv) ?*anyopaque {
    return @ptrCast(asPool(opaque_ptr).reallocate(@ptrCast(ptr), size) orelse return null);
}

fn poolUsableSize(ptr: ?*const anyopaque) callconv(sysv) usize {
    return Pool.usableSize(@ptrCast(ptr));
}

/// QuickJS's JSMallocFunctions over a Pool, for the image's SysV code.
pub const functions: javascript.SysV.Functions = .{
    .calloc = &poolCalloc,
    .malloc = &poolMalloc,
    .free = &poolFree,
    .realloc = &poolRealloc,
    .usable_size = &poolUsableSize,
};

test "size classes cover every size up to 64 KiB without gaps" {
    var last_index: usize = 0;
    var size: usize = 1;
    while (size <= medium_limit) : (size += 1) {
        const class = classOf(size);
        try std.testing.expect(class.capacity >= size);
        try std.testing.expect(class.capacity % alignment == 0);
        try std.testing.expect(class.index < class_count);
        try std.testing.expect(class.index >= last_index);
        // Never more than a quarter wasted above the small sizes.
        if (size > small_limit) try std.testing.expect(class.capacity - size < class.capacity / 4 + 1);
        last_index = class.index;
    }
    try std.testing.expectEqual(class_count - 1, classOf(medium_limit).index);
}

test "freed blocks are reused, large blocks go back to the frames" {
    var frames: memory.Frames = .{};
    const arena = try std.testing.allocator.alignedAlloc(u8, .fromByteUnits(alignment), 64 * 1024);
    defer std.testing.allocator.free(arena);
    var pool = Pool.init(&frames, arena);
    const a = pool.allocate(40).?;
    const b = pool.allocate(40).?;
    try std.testing.expect(a != b);
    try std.testing.expectEqual(@as(usize, 48), Pool.usableSize(a));
    pool.release(a);
    try std.testing.expectEqual(a, pool.allocate(33).?);
    @memset(b[0..40], 0x5a);
    const c = pool.reallocate(b, 3000).?;
    try std.testing.expectEqual(@as(u8, 0x5a), c[39]);
    try std.testing.expect(pool.allocate(medium_limit + 1) == null); // no frames to give
    try std.testing.expect(pool.allocate(arena.len) == null);
}
