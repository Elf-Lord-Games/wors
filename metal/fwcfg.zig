//! QEMU's firmware configuration device, read through its two I/O ports.
//! The test harness passes the kernel its settings as a named file here
//! (`-fw_cfg name=opt/wors/config,file=...`). Real machines have no such
//! device, so the kernel then runs with its defaults.
const std = @import("std");
const io = @import("io.zig");

const selector = 0x510;
const data = 0x511;
const signature_key = 0x0000;
const directory_key = 0x0019;

fn read(out: []u8) void {
    for (out) |*byte| byte.* = io.readPort(data);
}

/// Copy the named file into `out` and return its size, or null if QEMU's
/// device or the file is absent.
pub fn find(name: []const u8, out: []u8) !?usize {
    io.write16(selector, signature_key);
    var signature: [4]u8 = undefined;
    read(&signature);
    if (!std.mem.eql(u8, &signature, "QEMU")) return null;

    io.write16(selector, directory_key);
    var count_bytes: [4]u8 = undefined;
    read(&count_bytes);
    const count = std.mem.readInt(u32, &count_bytes, .big);
    for (0..@min(count, 4096)) |_| {
        var entry: [64]u8 = undefined; // size, key, reserved, 56-byte name
        read(&entry);
        if (!std.mem.eql(u8, std.mem.sliceTo(entry[8..], 0), name)) continue;
        const size = std.mem.readInt(u32, entry[0..4], .big);
        if (size > out.len) return error.ConfigTooLarge;
        io.write16(selector, std.mem.readInt(u16, entry[4..6], .big));
        read(out[0..size]);
        return size;
    }
    return null;
}
