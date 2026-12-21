const std = @import("std");
const io = @import("io.zig");
const timer = @import("timer.zig");
const memory = @import("memory.zig");

const config_address = 0xcf8;
const config_data = 0xcfc;
const page_size = memory.page_size;
const max_queue = 32_768;
const flush_feature = 1 << 9;
const read_only_feature = 1 << 5;
const next = 1;
const device_writes = 2;
const sector_size = 512;
pub const max_read_sectors = 128;

const Descriptor = extern struct {
    address: u64,
    length: u32,
    flags: u16,
    next_index: u16,
};
const Used = extern struct { id: u32, length: u32 };
const Op = enum(u32) { read = 0, write = 1, flush = 4 };
const Header = extern struct { op: Op, reserved: u32 = 0, sector: u64 };

var header: Header = undefined;
var reply: u8 = undefined;
var sector_buffer: [max_read_sectors * sector_size]u8 align(16) = undefined;

fn selectConfig(slot: u32, function: u32, offset: u32) void {
    io.write32(config_address, 0x8000_0000 | (slot << 11) | (function << 8) | offset);
}

fn pciPort(index: usize) !u16 {
    // The prototype attaches its transitional VirtIO devices directly to bus 0.
    var seen: usize = 0;
    for (0..32) |slot| {
        for (0..8) |function| {
            selectConfig(@intCast(slot), @intCast(function), 0);
            if (io.read32(config_data) != 0x1001_1af4) continue;
            seen += 1;
            if (seen <= index) continue;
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
    count: u16,
    queue: []align(page_size) u8,
    available_offset: usize,
    used_offset: usize,
    submitted: u16 = 0,
    consumed: u16 = 0,
    sectors: u64,
    writable: bool,
    failed: bool = false,

    pub fn start(frames: *memory.Frames, log: *const fn ([]const u8) void) !Device {
        return startAt(frames, log, 0);
    }

    /// The disk at this position among the VirtIO block devices, in PCI order.
    pub fn startAt(frames: *memory.Frames, log: *const fn ([]const u8) void, index: usize) !Device {
        const port = try pciPort(index);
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
        const available_offset = @sizeOf(Descriptor) * @as(usize, count);
        const used_offset = std.mem.alignForward(usize, available_offset + 6 + 2 * @as(usize, count), page_size);
        // Legacy devices choose the queue length. Some QEMU releases expose
        // 1024 descriptors even when a smaller size was requested by the host.
        const length = used_offset + 6 + @sizeOf(Used) * @as(usize, count);
        const queue = try frames.allocator().alignedAlloc(u8, .fromByteUnits(page_size), length);
        @memset(queue, 0);
        const available_flags: *u16 = @ptrCast(@alignCast(&queue[available_offset]));
        available_flags.* = 1; // Poll completions and suppress queue interrupts.
        fence();
        io.write32(port + 8, @intCast(@intFromPtr(queue.ptr) / page_size));
        io.writePort(port + 18, 7); // Driver OK.

        const low: u64 = io.read32(port + 20);
        const high: u64 = io.read32(port + 24);
        return .{
            .port = port,
            .count = count,
            .queue = queue,
            .available_offset = available_offset,
            .used_offset = used_offset,
            .sectors = low | (high << 32),
            .writable = writable,
        };
    }

    pub fn buffer(_: *Device) *[512]u8 {
        return sector_buffer[0..sector_size];
    }

    pub fn transfer(self: *Device, op: Op, sector: u64) !void {
        try self.transferSectors(op, sector, 1);
    }

    pub fn readSectors(self: *Device, sector: u64, count: usize) ![]const u8 {
        if (count == 0 or count > max_read_sectors) return error.InvalidBlockReadLength;
        try self.transferSectors(.read, sector, count);
        return sector_buffer[0 .. count * sector_size];
    }

    pub fn writeSectors(self: *Device, sector: u64, bytes: []const u8) !void {
        if (bytes.len == 0 or bytes.len % sector_size != 0 or bytes.len > sector_buffer.len) return error.InvalidBlockWriteLength;
        @memcpy(sector_buffer[0..bytes.len], bytes);
        try self.transferSectors(.write, sector, bytes.len / sector_size);
    }

    pub fn flush(self: *Device) !void {
        try self.transferSectors(.flush, 0, 1);
    }

    fn transferSectors(self: *Device, op: Op, sector: u64, count: usize) !void {
        if (self.failed) return error.BlockQueueFailed;
        if (op != .flush and (sector >= self.sectors or count > self.sectors - sector)) return error.SectorOutOfRange;
        if (op != .read and !self.writable) return error.BlockWriteUnavailable;

        header = .{ .op = op, .sector = sector };
        reply = 0xff;
        const descriptors: [*]Descriptor = @ptrCast(self.queue.ptr);
        descriptors[0] = .{
            .address = @intFromPtr(&header),
            .length = @sizeOf(Header),
            .flags = next,
            .next_index = if (op == .flush) 2 else 1,
        };
        descriptors[1] = .{
            .address = @intFromPtr(&sector_buffer),
            .length = @intCast(count * sector_size),
            .flags = next | (if (op == .read) device_writes else @as(u16, 0)),
            .next_index = 2,
        };
        descriptors[2] = .{
            .address = @intFromPtr(&reply),
            .length = 1,
            .flags = device_writes,
            .next_index = 0,
        };

        const available_index: *volatile u16 = @ptrCast(@alignCast(&self.queue[self.available_offset + 2]));
        const available_ring: [*]volatile u16 = @ptrCast(@alignCast(&self.queue[self.available_offset + 4]));
        available_ring[self.submitted % self.count] = 0;
        fence();
        self.submitted +%= 1;
        available_index.* = self.submitted;
        fence();
        io.write16(self.port + 16, 0);

        const used_index: *volatile u16 = @ptrCast(@alignCast(&self.queue[self.used_offset + 2]));
        const started_at = timer.ticks();
        // A completion can arrive before the next PIT tick. Check briefly
        // before sleeping, especially when reading many sectors in sequence.
        for (0..1024) |_| {
            if (used_index.* != self.consumed) break;
            std.atomic.spinLoopHint();
        }
        while (used_index.* == self.consumed) {
            if (timer.ticks() -% started_at >= 200) {
                self.failed = true; // The device may still own these descriptors.
                return error.BlockRequestTimeout;
            }
            timer.idle();
        }
        fence();
        const used_ring: [*]volatile Used = @ptrCast(@alignCast(&self.queue[self.used_offset + 4]));
        if (used_index.* != self.consumed +% 1 or used_ring[self.consumed % self.count].id != 0) {
            self.failed = true;
            return error.InvalidBlockCompletion;
        }
        self.consumed +%= 1;
        _ = io.readPort(self.port + 19); // Clear the device's interrupt status.
        if (@as(*volatile u8, &reply).* != 0) return error.BlockRequestFailed;
    }
};
