const std = @import("std");
const no_execute = @import("cpu.zig").no_execute;
const page_size = @import("memory.zig").page_size;
const address_mask = 0x000f_ffff_ffff_f000;

fn get(comptime T: type, bytes: []const u8, offset: usize) T {
    return std.mem.readInt(T, bytes[offset..][0..@sizeOf(T)], .little);
}

pub fn unload(allocator: std.mem.Allocator, pages: []u64) void {
    for (pages) |*entry| {
        if (entry.* == 0) continue;
        const physical: [*]align(page_size) u8 = @ptrFromInt(entry.* & address_mask);
        const page: []align(page_size) u8 = physical[0..page_size];
        entry.* = 0;
        allocator.free(page);
    }
}

/// Populate an empty user page table with the loadable parts of a static ELF.
pub fn load(allocator: std.mem.Allocator, image: []const u8, base: usize, pages: []u64) !usize {
    return loadFrom(allocator, MemoryImage{ .bytes = image }, base, pages);
}

const MemoryImage = struct {
    bytes: []const u8,

    fn size(self: MemoryImage) usize {
        return self.bytes.len;
    }

    fn readAt(self: MemoryImage, offset: usize, output: []u8) !void {
        @memcpy(output, self.bytes[offset..][0..output.len]);
    }
};

pub fn loadFrom(allocator: std.mem.Allocator, source: anytype, base: usize, pages: []u64) !usize {
    if (base % page_size != 0) return error.InvalidUserImage;
    for (pages) |entry| {
        if (entry != 0) return error.UserImageInUse;
    }
    const image_size = source.size();
    var file_header: [64]u8 = undefined;
    if (image_size < file_header.len) return error.InvalidUserElf;
    try source.readAt(0, &file_header);
    if (!std.mem.eql(u8, file_header[0..7], "\x7fELF\x02\x01\x01") or
        get(u16, &file_header, 16) != 2 or get(u16, &file_header, 18) != 62 or get(u32, &file_header, 20) != 1)
        return error.InvalidUserElf;
    const entry = get(u64, &file_header, 24);
    const first = get(u64, &file_header, 32);
    const count: usize = get(u16, &file_header, 56);
    if (get(u16, &file_header, 54) != 56 or first > image_size or count > (image_size - first) / 56)
        return error.InvalidUserElf;
    const headers = try allocator.alloc(u8, count * 56);
    defer allocator.free(headers);
    try source.readAt(first, headers);

    errdefer unload(allocator, pages);
    const capacity = pages.len * page_size;
    var has_entry = false;
    for (0..count) |index| {
        const header = headers[index * 56 ..][0..56];
        switch (get(u32, header, 0)) {
            1 => {},
            2, 3 => return error.UnsupportedUserElf, // Dynamic linking and interpreter.
            // Static libc reads its TLS template from the mapped ELF image.
            else => continue,
        }
        const flags = get(u32, header, 4);
        const offset = get(u64, header, 8);
        const address = get(u64, header, 16);
        const file_size = get(u64, header, 32);
        const size = get(u64, header, 40);
        if (address < base or address % page_size != 0 or offset % page_size != 0 or
            file_size > size or offset > image_size or file_size > image_size - offset or
            flags & 4 == 0 or flags & 3 == 3) return error.InvalidUserElf;
        const relative = address - base;
        if (relative > capacity or size > capacity - relative) return error.InvalidUserElf;
        const end = std.mem.alignForward(usize, size, page_size);
        var page: usize = 0;
        while (page < end) : (page += page_size) {
            const mapping = &pages[(relative + page) / page_size];
            if (mapping.* != 0) return error.OverlappingUserSegments;
            const physical = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), page_size);
            @memset(physical, 0);
            const permission: u64 = if (flags & 2 != 0) 7 else 5;
            mapping.* = @intFromPtr(physical.ptr) | permission | (if (flags & 1 == 0) no_execute else 0);
            const copied = @min(page_size, file_size -| page);
            if (copied != 0) try source.readAt(offset + page, physical[0..copied]);
        }
        has_entry = has_entry or (flags & 1 != 0 and entry >= address and entry - address < file_size);
    }
    if (!has_entry) return error.InvalidUserEntry;
    return entry;
}

test "load a static image and reject truncated and writable code segments" {
    const fixture = @embedFile(".cache/user-demo.elf");
    const base = 1 << 39;
    const allocator = std.testing.allocator;
    var pages: [8]u64 = @splat(0);
    defer unload(allocator, &pages);
    try std.testing.expectEqual(@as(usize, base + page_size), try load(allocator, fixture, base, &pages));
    try std.testing.expectEqual(@as(u64, 5), pages[1] & 7);
    try std.testing.expectEqual(@as(u64, 7), pages[2] & 7);
    try std.testing.expectEqual(@as(u64, 0), pages[1] & no_execute);
    try std.testing.expectEqual(no_execute, pages[2] & no_execute);
    const data: *const [page_size]u8 = @ptrFromInt(pages[2] & address_mask);
    try std.testing.expectEqual(@as(u32, 19), get(u32, data, 0));
    try std.testing.expectEqual(@as(u64, 0), get(u64, data, 8));

    unload(allocator, &pages);
    try std.testing.expectError(error.InvalidUserElf, load(allocator, fixture[0..512], base, &pages));
    var malformed = fixture[0..fixture.len].*;
    const first = get(u64, &malformed, 32);
    std.mem.writeInt(u32, malformed[first + 56 + 4 ..][0..4], 3, .little);
    try std.testing.expectError(error.InvalidUserElf, load(allocator, &malformed, base, &pages));
    try std.testing.expectEqual([_]u64{0} ** pages.len, pages);
}

test "release mapped pages after a startup image read fails" {
    const fixture = @embedFile(".cache/user-demo.elf");
    const FaultingImage = struct {
        fn size(_: @This()) usize {
            return fixture.len;
        }

        fn readAt(_: @This(), offset: usize, output: []u8) !void {
            if (offset >= page_size) return error.ReadFailed;
            @memcpy(output, fixture[offset..][0..output.len]);
        }
    };
    var pages: [8]u64 = @splat(0);
    try std.testing.expectError(error.ReadFailed, loadFrom(std.testing.allocator, FaultingImage{}, 1 << 39, &pages));
    try std.testing.expectEqual([_]u64{0} ** pages.len, pages);
}
