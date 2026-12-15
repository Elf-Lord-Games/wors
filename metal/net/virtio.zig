//! What the legacy (transitional) VirtIO PCI devices share: finding them on
//! PCI bus 0, the port layout of their common header, and split queues.
//!
//! The kernel supplies port I/O as a type `Io` with the functions of
//! metal/io.zig (readPort, writePort, read16, write16, read32, write32) and
//! `pause()`, which waits a little, such as until the next timer tick. Tests
//! pass a fake device instead (fake_virtio.zig).
const std = @import("std");

pub const page_size = 4096;
/// A legacy driver cannot shrink a queue, so it takes the size the device
/// reports. The VirtIO specification caps a split queue at 32768 entries.
pub const max_queue = 32768;

const config_address = 0xcf8;
const config_data = 0xcfc;

// Offsets in the legacy common header, without MSI-X.
pub const host_features = 0;
pub const guest_features = 4;
pub const queue_address = 8;
pub const queue_size = 12;
pub const queue_select = 14;
pub const queue_notify = 16;
pub const device_status = 18;
pub const isr_status = 19;
pub const device_config = 20;

pub const next = 1;
pub const device_writes = 2;

pub const Descriptor = extern struct {
    address: u64,
    length: u32,
    flags: u16,
    next_index: u16,
};
pub const Used = extern struct { id: u32, length: u32 };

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

pub fn fence() void {
    asm volatile ("mfence" ::: .{ .memory = true });
}

pub fn Bus(comptime Io: type) type {
    return struct {
        fn selectConfig(slot: u32, function: u32, offset: u32) void {
            Io.write32(config_address, 0x8000_0000 | (slot << 11) | (function << 8) | offset);
        }

        /// The I/O port of the first transitional VirtIO device with this PCI
        /// device ID (0x1000 network, 0x1001 block), with I/O and bus mastering on.
        pub fn findDevice(device_id: u16) !u16 {
            const wanted = (@as(u32, device_id) << 16) | 0x1af4;
            for (0..32) |slot| {
                for (0..8) |function| {
                    selectConfig(@intCast(slot), @intCast(function), 0);
                    if (Io.read32(config_data) != wanted) continue;
                    selectConfig(@intCast(slot), @intCast(function), 0x10);
                    const bar = Io.read32(config_data);
                    const port = bar & ~@as(u32, 3);
                    if (bar & 1 == 0 or port == 0 or port > 0xffe0) return error.InvalidVirtioPort;
                    selectConfig(@intCast(slot), @intCast(function), 4);
                    Io.write16(config_data, Io.read16(config_data) | 0x05); // I/O space and bus master.
                    return @intCast(port);
                }
            }
            return error.NoVirtioDevice;
        }

        /// Reset the device, dropping any queue the firmware left behind.
        pub fn reset(port: u16) !void {
            Io.writePort(port + device_status, 0);
            var waits: usize = 0;
            while (Io.readPort(port + device_status) != 0) : (waits += 1) {
                if (waits >= 20) return error.VirtioResetFailed;
                Io.pause();
            }
        }

        /// A split queue, polled: the driver asks the device not to interrupt.
        pub const Queue = struct {
            memory: []align(page_size) u8,
            count: u16,
            layout: Layout,
            index: u16,
            port: u16,
            available_next: u16 = 0,
            used_seen: u16 = 0,

            /// Select queue `index`, allocate its ring at the size the device
            /// reports, and give the device its address. Memory must be
            /// identity mapped below 16 TiB: the legacy register takes a
            /// 32-bit page number.
            pub fn start(allocator: std.mem.Allocator, port: u16, index: u16) !Queue {
                Io.write16(port + queue_select, index);
                const count = Io.read16(port + queue_size);
                if (count < 4 or count > max_queue or !std.math.isPowerOfTwo(count)) return error.InvalidVirtioQueue;
                const layout: Layout = .of(count);
                const ring = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), layout.size);
                @memset(ring, 0);
                const page = std.math.cast(u32, @intFromPtr(ring.ptr) / page_size) orelse return error.InvalidVirtioQueue;
                const queue: Queue = .{ .memory = ring, .count = count, .layout = layout, .index = index, .port = port };
                queue.availableFlags().* = 1; // No interrupts: the kernel polls.
                fence();
                Io.write32(port + queue_address, page);
                return queue;
            }

            pub fn descriptors(self: Queue) [*]Descriptor {
                return @ptrCast(@alignCast(self.memory.ptr));
            }

            fn availableFlags(self: Queue) *volatile u16 {
                return @ptrCast(@alignCast(&self.memory[self.layout.available]));
            }

            /// Offer the chain that starts at `head`. Call notify() to tell the device.
            pub fn offer(self: *Queue, head: u16) void {
                const ring: [*]volatile u16 = @ptrCast(@alignCast(&self.memory[self.layout.available + 4]));
                ring[self.available_next % self.count] = head;
                fence();
                self.available_next +%= 1;
                const available_index: *volatile u16 = @ptrCast(@alignCast(&self.memory[self.layout.available + 2]));
                available_index.* = self.available_next;
                fence();
            }

            pub fn notify(self: Queue) void {
                Io.write16(self.port + queue_notify, self.index);
            }

            /// The next chain the device has finished with, if any.
            pub fn take(self: *Queue) ?Used {
                if (!self.hasUsed()) return null;
                fence();
                const ring: [*]volatile Used = @ptrCast(@alignCast(&self.memory[self.layout.used + 4]));
                const element = ring[self.used_seen % self.count];
                self.used_seen +%= 1;
                return .{ .id = element.id, .length = element.length };
            }

            pub fn hasUsed(self: Queue) bool {
                const used_index: *volatile u16 = @ptrCast(@alignCast(&self.memory[self.layout.used + 2]));
                return used_index.* != self.used_seen;
            }
        };
    };
}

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
