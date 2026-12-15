const std = @import("std");
const io = @import("io.zig");
const memory = @import("memory.zig");
const timer = @import("timer.zig");

const config_address = 0xcf8;
const config_data = 0xcfc;
const page_size = memory.page_size;
// A legacy driver cannot shrink the queue, so it takes the size the device
// reports. The VirtIO specification caps a split queue at 32768 entries.
const max_queue = 32768;
const flush_feature = 1 << 9;
const read_only_feature = 1 << 5;
const next = 1;
const device_writes = 2;

const Descriptor = extern struct {
    address: u64,
    length: u32,
    flags: u16,
    next_index: u16,
};
const Used = extern struct { id: u32, length: u32 };
const Op = enum(u32) { read = 0, write = 1, flush = 4 };
const Header = extern struct { op: Op, reserved: u32 = 0, sector: u64 };

/// Byte offsets of a legacy split queue: the descriptor table, the available
/// ring, then the used ring on the next page boundary (VirtIO 1.x, 2.7.2).
pub const Layout = struct {
    available: usize,
    used: usize,
    size: usize,

    pub fn of(count: u16) Layout {
        const available = @sizeOf(Descriptor) * @as(usize, count);
        const used = std.mem.alignForward(usize, available + 6 + 2 * @as(usize, count), page_size);
        return .{
            .available = available,
            .used = used,
            .size = std.mem.alignForward(usize, used + 6 + @sizeOf(Used) * @as(usize, count), page_size),
        };
    }
};

var header: Header = undefined;
var reply: u8 = undefined;
var sector_buffer: [512]u8 = undefined;

fn selectConfig(slot: u32, function: u32, offset: u32) void {
    io.write32(config_address, 0x8000_0000 | (slot << 11) | (function << 8) | offset);
}

fn pciPort() !u16 {
    // The prototype attaches its transitional VirtIO device directly to bus 0.
    for (0..32) |slot| {
        for (0..8) |function| {
            selectConfig(@intCast(slot), @intCast(function), 0);
            if (io.read32(config_data) != 0x1001_1af4) continue;
            selectConfig(@intCast(slot), @intCast(function), 0x10);
            const bar = io.read32(config_data);
            const port = bar & ~@as(u32, 3);
            if (bar & 1 == 0 or port == 0 or port > 0xffe0) return error.InvalidBlockPort;
            selectConfig(@intCast(slot), @intCast(function), 4);
            io.write16(config_data, io.read16(config_data) | 0x05); // I/O space and bus master.
            return @intCast(port);
        }
    }
    return error.NoBlockDevice;
}

fn fence() void {
    asm volatile ("mfence" ::: .{ .memory = true });
}

pub const Device = struct {
    port: u16,
    queue: []align(page_size) u8,
    count: u16,
    available_offset: usize,
    used_offset: usize,
    submitted: u16 = 0,
    consumed: u16 = 0,
    sectors: u64,
    writable: bool,

    pub fn start(frames: *memory.Frames, log: *const fn ([]const u8) void) !Device {
        const port = try pciPort();
        io.writePort(port + 18, 0); // Reset any queue left by firmware.
        const reset_at = timer.ticks();
        while (io.readPort(port + 18) != 0) {
            if (timer.ticks() -% reset_at >= 20) return error.BlockResetFailed;
            timer.idle();
        }
        io.writePort(port + 18, 1); // Acknowledge.
        io.writePort(port + 18, 3); // Driver present.
        const features = io.read32(port);
        const writable = features & flush_feature != 0 and features & read_only_feature == 0;
        io.write32(port + 4, if (writable) flush_feature else 0);

        io.write16(port + 14, 0);
        const count = io.read16(port + 12);
        if (count < 4 or count > max_queue or !std.math.isPowerOfTwo(count)) {
            var line: [144]u8 = undefined;
            log(std.fmt.bufPrint(&line, "WORS_METAL: block I/O {x}, features {x}, status {x}, queue {d}, size {d}\r\n", .{
                port, features, io.readPort(port + 18), io.read16(port + 14), count,
            }) catch unreachable);
            return error.InvalidBlockQueue;
        }
        const layout: Layout = .of(count);
        // Frames are identity mapped, so the ring's address is also its
        // physical address. The legacy 32-bit page number reaches 16 TiB.
        const queue = try frames.allocator().alignedAlloc(u8, .fromByteUnits(page_size), layout.size);
        @memset(queue, 0);
        const available_flags: *u16 = @ptrCast(@alignCast(&queue[layout.available]));
        available_flags.* = 1; // Poll completions and suppress queue interrupts.
        fence();
        io.write32(port + 8, @intCast(@intFromPtr(queue.ptr) / page_size));
        io.writePort(port + 18, 7); // Driver OK.

        const low: u64 = io.read32(port + 20);
        const high: u64 = io.read32(port + 24);
        return .{
            .port = port,
            .queue = queue,
            .count = count,
            .available_offset = layout.available,
            .used_offset = layout.used,
            .sectors = low | (high << 32),
            .writable = writable,
        };
    }

    pub fn buffer(_: *Device) *[512]u8 {
        return &sector_buffer;
    }

    pub fn transfer(self: *Device, op: Op, sector: u64) !void {
        if (op != .flush and sector >= self.sectors) return error.SectorOutOfRange;
        if (op != .read and !self.writable) return error.BlockWriteUnavailable;

        header = .{ .op = op, .sector = sector };
        reply = 0xff;
        const queue = self.queue;
        const descriptors: [*]Descriptor = @ptrCast(@alignCast(queue.ptr));
        descriptors[0] = .{
            .address = @intFromPtr(&header),
            .length = @sizeOf(Header),
            .flags = next,
            .next_index = if (op == .flush) 2 else 1,
        };
        descriptors[1] = .{
            .address = @intFromPtr(&sector_buffer),
            .length = sector_buffer.len,
            .flags = next | (if (op == .read) device_writes else @as(u16, 0)),
            .next_index = 2,
        };
        descriptors[2] = .{
            .address = @intFromPtr(&reply),
            .length = 1,
            .flags = device_writes,
            .next_index = 0,
        };

        const available_index: *volatile u16 = @ptrCast(@alignCast(&queue[self.available_offset + 2]));
        const available_ring: [*]volatile u16 = @ptrCast(@alignCast(&queue[self.available_offset + 4]));
        available_ring[self.submitted % self.count] = 0;
        fence();
        self.submitted +%= 1;
        available_index.* = self.submitted;
        fence();
        io.write16(self.port + 16, 0);

        const used_index: *volatile u16 = @ptrCast(@alignCast(&queue[self.used_offset + 2]));
        const started_at = timer.ticks();
        while (used_index.* == self.consumed) {
            if (timer.ticks() -% started_at >= 200) return error.BlockRequestTimeout;
            timer.idle();
        }
        fence();
        const used_ring: [*]volatile Used = @ptrCast(@alignCast(&queue[self.used_offset + 4]));
        if (used_index.* != self.consumed +% 1 or used_ring[self.consumed % self.count].id != 0) return error.InvalidBlockCompletion;
        self.consumed +%= 1;
        _ = io.readPort(self.port + 19); // Clear the device's interrupt status.
        if (@as(*volatile u8, &reply).* != 0) return error.BlockRequestFailed;
    }
};

test "queue layout fits each size QEMU and the specification allow" {
    const small: Layout = .of(256);
    try std.testing.expectEqual(@as(usize, 4096), small.available);
    try std.testing.expectEqual(@as(usize, 2 * page_size), small.used);
    try std.testing.expectEqual(@as(usize, 3 * page_size), small.size);
    const large: Layout = .of(1024);
    try std.testing.expectEqual(@as(usize, 16384), large.available);
    try std.testing.expectEqual(@as(usize, 5 * page_size), large.used);
    try std.testing.expectEqual(@as(usize, 8 * page_size), large.size);
    const largest: Layout = .of(max_queue);
    try std.testing.expectEqual(@as(usize, 512 * 1024 + 64 * 1024 + page_size), largest.used);
    try std.testing.expectEqual(largest.used + 256 * 1024 + page_size, largest.size);
}
