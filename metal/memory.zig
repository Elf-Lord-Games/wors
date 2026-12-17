const std = @import("std");
const uefi = std.os.uefi;

pub const page_size = 4096;
const first_page = (1024 * 1024) / page_size;
const page_count = (4 * @as(u64, 1024) * 1024 * 1024) / page_size;
const Pages = std.bit_set.ArrayBitSet(u64, page_count);

pub const Frames = struct {
    managed: Pages = .empty,
    free: Pages = .empty,
    next_word: usize = first_page / 64,

    pub fn countPages(self: *const Frames, free_only: bool) usize {
        const bitmap = if (free_only) &self.free else &self.managed;
        var pages: usize = 0;
        for (&bitmap.masks) |word| pages += @popCount(word);
        return pages;
    }

    /// Until the kernel owns its page tables, only use conventional pages
    /// within the low identity-mapped address space of the QEMU target.
    pub fn addMap(self: *Frames, map: uefi.tables.MemoryMapSlice) void {
        var descriptors = map.iterator();
        while (descriptors.next()) |desc| {
            if (desc.type == .conventional_memory) self.addRange(desc.physical_start, desc.number_of_pages);
        }
    }

    fn addRange(self: *Frames, address: u64, count: u64) void {
        if (address % page_size != 0) return;
        const start = address / page_size;
        if (start >= page_count) return;
        const end = start + @min(count, page_count - start);
        const first = @max(start, first_page);
        if (first >= end) return;
        self.managed.setRangeValue(.{ .start = @intCast(first), .end = @intCast(end) }, true);
        self.free.setRangeValue(.{ .start = @intCast(first), .end = @intCast(end) }, true);
    }

    pub fn acquire(self: *Frames) error{OutOfFrames}!usize {
        while (self.next_word < self.free.masks.len) : (self.next_word += 1) {
            const word = self.free.masks[self.next_word];
            if (word != 0) {
                const page = self.next_word * 64 + @ctz(word);
                self.free.unset(page);
                return page * page_size;
            }
        }
        return error.OutOfFrames;
    }

    fn acquireRun(self: *Frames, pages: usize, alignment: std.mem.Alignment) error{OutOfFrames}!usize {
        if (pages > page_count) return error.OutOfFrames;
        const align_pages = @max(1, alignment.toByteUnits() / page_size);
        var first = std.mem.alignForward(usize, self.next_word * 64, align_pages);
        while (first <= page_count - pages) {
            const end = first + pages;
            var page = first;
            while (page < end and self.hasFreePage(page)) : (page += 1) {}
            if (page == end) {
                self.free.setRangeValue(.{ .start = first, .end = end }, false);
                while (self.next_word < self.free.masks.len and self.free.masks[self.next_word] == 0) : (self.next_word += 1) {}
                return first * page_size;
            }
            first = std.mem.alignForward(usize, page + 1, align_pages);
        }
        return error.OutOfFrames;
    }

    fn hasFreePage(self: *const Frames, page: usize) bool {
        return self.free.masks[page / 64] & (@as(u64, 1) << @as(u6, @truncate(page))) != 0;
    }

    pub fn claim(self: *Frames, address: usize, size: usize) error{FramesNotAvailable}!void {
        const start = address / page_size;
        const count = pagesFor(size);
        if (address % page_size != 0 or count == 0 or start >= page_count or count > page_count - start) {
            return error.FramesNotAvailable;
        }
        for (start..start + count) |page| {
            if (!self.hasFreePage(page)) return error.FramesNotAvailable;
        }
        self.free.setRangeValue(.{ .start = start, .end = start + count }, false);
    }

    pub fn release(self: *Frames, address: usize) error{ UnmanagedFrame, FrameAlreadyFree }!void {
        const page = address / page_size;
        if (address % page_size != 0 or page >= page_count) return error.UnmanagedFrame;
        const word = page / 64;
        const bit = @as(u64, 1) << @as(u6, @truncate(page));
        // Inspect one word directly to avoid copying either bitmap to the stack.
        if (self.managed.masks[word] & bit == 0) return error.UnmanagedFrame;
        if (self.free.masks[word] & bit != 0) return error.FrameAlreadyFree;
        self.free.masks[word] |= bit;
        self.next_word = @min(self.next_word, word);
    }

    /// Page-backed allocator for the kernel heap. Addresses are usable as
    /// pointers under the kernel's bootstrap identity map.
    pub fn allocator(self: *Frames) std.mem.Allocator {
        return .{ .ptr = self, .vtable = &.{
            .alloc = allocateBytes,
            .resize = resizeBytes,
            .remap = remapBytes,
            .free = freeBytes,
        } };
    }

    fn pagesFor(bytes: usize) usize {
        return bytes / page_size + @intFromBool(bytes % page_size != 0);
    }

    fn allocateBytes(ctx: *anyopaque, len: usize, alignment: std.mem.Alignment, _: usize) ?[*]u8 {
        const self: *Frames = @ptrCast(@alignCast(ctx));
        const address = self.acquireRun(pagesFor(len), alignment) catch return null;
        return @ptrFromInt(address);
    }

    fn resizeBytes(ctx: *anyopaque, region: []u8, _: std.mem.Alignment, len: usize, _: usize) bool {
        const self: *Frames = @ptrCast(@alignCast(ctx));
        const old_pages = pagesFor(region.len);
        const new_pages = pagesFor(len);
        if (new_pages > old_pages) return false;
        const address = @intFromPtr(region.ptr);
        for (new_pages..old_pages) |page| self.release(address + page * page_size) catch unreachable;
        return true;
    }

    fn remapBytes(ctx: *anyopaque, region: []u8, alignment: std.mem.Alignment, len: usize, ret_addr: usize) ?[*]u8 {
        return if (resizeBytes(ctx, region, alignment, len, ret_addr)) region.ptr else null;
    }

    fn freeBytes(ctx: *anyopaque, region: []u8, _: std.mem.Alignment, _: usize) void {
        const self: *Frames = @ptrCast(@alignCast(ctx));
        const address = @intFromPtr(region.ptr);
        for (0..pagesFor(region.len)) |page| self.release(address + page * page_size) catch unreachable;
    }
};

test "frames skip low, reserved and high memory and reuse released pages" {
    const kinds = [_]uefi.tables.MemoryType{ .conventional_memory, .reserved_memory_type, .conventional_memory, .conventional_memory };
    const starts = [_]u64{ 0, 0x100000, 0x101000, 0x1_0000_0000 };
    const counts = [_]u64{ first_page, 1, 2, 1 };
    var descriptors: [kinds.len]uefi.tables.MemoryDescriptor = undefined;
    for (&descriptors, kinds, starts, counts) |*desc, kind, start, count| {
        desc.* = .{
            .type = kind,
            .physical_start = start,
            .virtual_start = 0,
            .number_of_pages = count,
            .attribute = @bitCast(@as(u64, 0)),
        };
    }
    var frames: Frames = .{};
    frames.addMap(.{
        .info = .{ .key = @enumFromInt(0), .descriptor_size = @sizeOf(uefi.tables.MemoryDescriptor), .descriptor_version = 1, .len = descriptors.len },
        .ptr = @ptrCast(&descriptors),
    });
    try std.testing.expectEqual(@as(usize, 0x101000), try frames.acquire());
    try std.testing.expectEqual(@as(usize, 0x102000), try frames.acquire());
    try std.testing.expectError(error.OutOfFrames, frames.acquire());
    try std.testing.expectError(error.UnmanagedFrame, frames.release(0x100000));
    try std.testing.expectError(error.UnmanagedFrame, frames.release(0x101001));
    try frames.release(0x101000);
    try std.testing.expectError(error.FrameAlreadyFree, frames.release(0x101000));
    try std.testing.expectEqual(@as(usize, 0x101000), try frames.acquire());
}

test "contiguous allocation honors larger alignment and never spans a hole" {
    var frames: Frames = .{};
    frames.addRange(0x102000, 2);
    frames.addRange(0x108000, 4);
    try std.testing.expectEqual(@as(usize, 0x108000), try frames.acquireRun(3, .fromByteUnits(8192)));
    try std.testing.expectError(error.OutOfFrames, frames.acquireRun(3, .fromByteUnits(4096)));
    try std.testing.expectEqual(@as(usize, 0x102000), try frames.acquireRun(2, .fromByteUnits(8192)));
}

test "claiming unavailable pages leaves the adjacent free range intact" {
    var frames: Frames = .{};
    frames.addRange(0x102000, 2);
    try std.testing.expectError(error.FramesNotAvailable, frames.claim(0x102000, 3 * page_size));
    try frames.claim(0x102000, 2 * page_size);
    try std.testing.expectError(error.OutOfFrames, frames.acquire());
    try frames.release(0x103000);
    try std.testing.expectEqual(@as(usize, 0x103000), try frames.acquire());
}
