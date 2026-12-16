const std = @import("std");
const no_execute = @import("cpu.zig").no_execute;
const page_size = @import("memory.zig").page_size;

fn get(comptime T: type, bytes: []const u8, offset: usize) T {
    return std.mem.readInt(T, bytes[offset..][0..@sizeOf(T)], .little);
}

/// Load a static x86-64 executable into a page-aligned user image.
/// The caller owns the zeroed pages and installs their hardware permissions.
pub fn load(image: []const u8, base: usize, bytes: []u8, pages: []u64) !usize {
    if (base % page_size != 0 or bytes.len % page_size != 0 or
        @intFromPtr(bytes.ptr) % page_size != 0 or pages.len != bytes.len / page_size)
        return error.InvalidUserImage;
    if (image.len < 64 or !std.mem.eql(u8, image[0..7], "\x7fELF\x02\x01\x01") or
        get(u16, image, 16) != 2 or get(u16, image, 18) != 62 or get(u32, image, 20) != 1)
        return error.InvalidUserElf;
    const entry = get(u64, image, 24);
    const first = get(u64, image, 32);
    const count = get(u16, image, 56);
    if (get(u16, image, 54) != 56 or first > image.len or count > (image.len - first) / 56)
        return error.InvalidUserElf;

    var has_entry = false;
    for (0..count) |index| {
        const header = image[first + index * 56 ..][0..56];
        switch (get(u32, header, 0)) {
            1 => {},
            2, 3, 7 => return error.UnsupportedUserElf, // Dynamic linking, interpreter, TLS.
            else => continue,
        }
        const flags = get(u32, header, 4);
        const offset = get(u64, header, 8);
        const address = get(u64, header, 16);
        const file_size = get(u64, header, 32);
        const size = get(u64, header, 40);
        if (address < base or address % page_size != 0 or offset % page_size != 0 or
            file_size > size or offset > image.len or file_size > image.len - offset or
            flags & 4 == 0 or flags & 3 == 3) return error.InvalidUserElf;
        const relative = address - base;
        if (relative > bytes.len or size > bytes.len - relative) return error.InvalidUserElf;
        const end = std.mem.alignForward(usize, relative + size, page_size);
        var page = relative;
        while (page < end) : (page += page_size) {
            const mapping = &pages[page / page_size];
            if (mapping.* != 0) return error.OverlappingUserSegments;
            const permission: u64 = if (flags & 2 != 0) 7 else 5;
            mapping.* = @intFromPtr(bytes.ptr + page) | permission | (if (flags & 1 == 0) no_execute else 0);
        }
        @memcpy(bytes[relative..][0..file_size], image[offset..][0..file_size]);
        has_entry = has_entry or (flags & 1 != 0 and entry >= address and entry - address < file_size);
    }
    if (!has_entry) return error.InvalidUserEntry;
    return entry;
}

test "load a static image and reject truncated and writable code segments" {
    const fixture = @embedFile(".cache/user-demo.elf");
    const base = 1 << 39;
    var storage: [8 * page_size]u8 align(page_size) = @splat(0);
    var pages: [8]u64 = @splat(0);
    try std.testing.expectEqual(@as(usize, base + page_size), try load(fixture, base, &storage, &pages));
    try std.testing.expectEqual(@as(u64, 5), pages[1] & 7);
    try std.testing.expectEqual(@as(u64, 7), pages[2] & 7);
    try std.testing.expectEqual(@as(u64, 0), pages[1] & no_execute);
    try std.testing.expectEqual(no_execute, pages[2] & no_execute);
    try std.testing.expectEqual(@as(u32, 19), get(u32, &storage, 2 * page_size));
    try std.testing.expectEqual(@as(u64, 0), get(u64, &storage, 2 * page_size + 8));

    @memset(&pages, 0);
    try std.testing.expectError(error.InvalidUserElf, load(fixture[0..512], base, &storage, &pages));
    var malformed = fixture[0..fixture.len].*;
    const first = get(u64, &malformed, 32);
    std.mem.writeInt(u32, malformed[first + 4 ..][0..4], 7, .little);
    try std.testing.expectError(error.InvalidUserElf, load(&malformed, base, &storage, &pages));
}
