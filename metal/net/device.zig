//! The only native networking: a polled legacy virtio-net driver that moves
//! raw Ethernet frames. Everything above the wire (ARP, IP, TCP, DHCP, HTTP)
//! is JavaScript in this folder. README.md has the contract with the kernel.
const std = @import("std");
const virtio = @import("virtio.zig");
const frames = @import("frames.zig");

pub const max_frame = frames.max_frame;
pub const FrameQueue = frames.FrameQueue;

const mac_feature = 1 << 5;
const receive_queue = 0;
const transmit_queue = 1;
const header_size = 10; // virtio_net_hdr without mergeable buffers
const slot_size = 2048;
const data_offset = 16;
const max_slots = 128;

/// The driver for one card. `Io` is the kernel's port I/O (see virtio.zig).
pub fn Device(comptime Io: type) type {
    const Bus = virtio.Bus(Io);

    const Slots = struct {
        queue: Bus.Queue,
        buffers: []align(virtio.page_size) u8,
        count: u16,

        fn start(allocator: std.mem.Allocator, port: u16, index: u16) !@This() {
            const queue = try Bus.Queue.start(allocator, port, index);
            // Each frame takes two descriptors: the header and the frame. That
            // is the layout a legacy device without VIRTIO_F_ANY_LAYOUT requires.
            const count: u16 = @min(queue.count / 2, max_slots);
            const buffers = try allocator.alignedAlloc(u8, .fromByteUnits(virtio.page_size), @as(usize, count) * slot_size);
            @memset(buffers, 0);
            return .{ .queue = queue, .buffers = buffers, .count = count };
        }

        fn slot(self: @This(), index: usize) []u8 {
            return self.buffers[index * slot_size ..][0..slot_size];
        }

        /// Point descriptors 2i and 2i+1 at slot i: header, then up to `length` bytes.
        fn describe(self: @This(), index: u16, length: u32, flags: u16) void {
            const descriptors = self.queue.descriptors();
            const base = @intFromPtr(self.slot(index).ptr);
            descriptors[2 * index] = .{ .address = base, .length = header_size, .flags = virtio.next | flags, .next_index = 2 * index + 1 };
            descriptors[2 * index + 1] = .{ .address = base + data_offset, .length = length, .flags = flags, .next_index = 0 };
        }
    };

    return struct {
        const Self = @This();
        port: u16,
        mac: [6]u8,
        receive: Slots,
        transmit: Slots,
        transmit_free: [max_slots]bool = @splat(true),
        received: u64 = 0,
        sent: u64 = 0,
        /// Frames refused because every transmit slot was in flight: JavaScript's txFull.
        tx_full: u64 = 0,

        /// Find the first virtio-net card and start it. `allocator` must give
        /// identity-mapped memory, such as the kernel's frame allocator.
        /// Errors: NoNetworkDevice (503 for JavaScript), and NetworkWithoutMac,
        /// InvalidNetworkPort, NetworkResetFailed or InvalidNetworkQueue (500).
        pub fn start(allocator: std.mem.Allocator) !Self {
            const port = Bus.findDevice(0x1000) catch |err| return switch (err) {
                error.NoVirtioDevice => error.NoNetworkDevice,
                else => error.InvalidNetworkPort,
            };
            Bus.reset(port) catch return error.NetworkResetFailed;
            Io.writePort(port + virtio.device_status, 1); // Acknowledge.
            Io.writePort(port + virtio.device_status, 3); // Driver present.
            const features = Io.read32(port + virtio.host_features);
            if (features & mac_feature == 0) return error.NetworkWithoutMac;
            Io.write32(port + virtio.guest_features, mac_feature);

            var device: Self = .{
                .port = port,
                .mac = undefined,
                .receive = Slots.start(allocator, port, receive_queue) catch return error.InvalidNetworkQueue,
                .transmit = Slots.start(allocator, port, transmit_queue) catch return error.InvalidNetworkQueue,
            };
            for (&device.mac, 0..) |*byte, i| byte.* = Io.readPort(port + virtio.device_config + @as(u16, @intCast(i)));

            for (0..device.receive.count) |i| {
                const index: u16 = @intCast(i);
                device.receive.describe(index, max_frame, virtio.device_writes);
                device.receive.queue.offer(2 * index);
            }
            Io.writePort(port + virtio.device_status, 7); // Driver OK.
            device.receive.queue.notify();
            return device;
        }

        /// Move every frame the card has received into `queue`, as copies, and
        /// give the buffers back to the card. A full queue drops and counts.
        /// Returns how many frames the card had. Safe from an interrupt
        /// handler as long as nothing else touches the queue meanwhile.
        pub fn receiveInto(self: *Self, queue: anytype) usize {
            var moved: usize = 0;
            while (self.receive.queue.take()) |done| : (moved += 1) {
                const index: u16 = @intCast(done.id / 2);
                const length = @min(done.length -| header_size, max_frame);
                _ = queue.push(self.receive.slot(index)[data_offset..][0..length]);
                self.receive.queue.offer(2 * index); // The same buffer goes back to the device.
            }
            if (moved > 0) self.receive.queue.notify();
            self.received += moved;
            return moved;
        }

        /// True when the card has a frame waiting, without taking it.
        pub fn pending(self: *Self) bool {
            return self.receive.queue.hasUsed();
        }

        fn reclaim(self: *Self) void {
            while (self.transmit.queue.take()) |done| self.transmit_free[done.id / 2] = true;
        }

        /// Copy one frame into a transmit slot and hand it to the card. False,
        /// and counted, when every slot is still in flight: the caller does
        /// not wait, and TCP sends the data again later.
        pub fn send(self: *Self, frame: []const u8) error{InvalidFrame}!bool {
            if (frame.len < 14 or frame.len > max_frame) return error.InvalidFrame;
            self.reclaim();
            const index: u16 = for (self.transmit_free[0..self.transmit.count], 0..) |free, i| {
                if (free) break @intCast(i);
            } else {
                self.tx_full += 1;
                return false;
            };
            self.transmit_free[index] = false;
            const slot = self.transmit.slot(index);
            @memset(slot[0..header_size], 0);
            @memcpy(slot[data_offset..][0..frame.len], frame);
            self.transmit.describe(index, @intCast(frame.len), 0);
            self.transmit.queue.offer(2 * index);
            self.transmit.queue.notify();
            self.sent += 1;
            return true;
        }
    };
}

const fake = @import("fake_virtio.zig");
const TestDevice = Device(fake.Io);

fn startTest(arena: *std.heap.FixedBufferAllocator, queue_size: u16) !TestDevice {
    fake.reset(queue_size);
    arena.reset();
    return TestDevice.start(arena.allocator());
}

var test_memory: [2 * 1024 * 1024]u8 align(virtio.page_size) = undefined;

fn testFrame(fill: u8, length: usize) [max_frame]u8 {
    var out: [max_frame]u8 = @splat(fill);
    out[0] = @intCast(length & 0xff);
    return out;
}

test "the driver finds the card, reads its MAC, and offers every receive buffer" {
    var arena: std.heap.FixedBufferAllocator = .init(&test_memory);
    const device = try startTest(&arena, 256);
    try std.testing.expectEqualSlices(u8, &fake.mac, &device.mac);
    try std.testing.expectEqual(@as(u8, 7), fake.state.status);
    try std.testing.expectEqual(@as(u32, 1 << 5), fake.state.guest_features);
    try std.testing.expectEqual(@as(usize, 128), fake.receiveBuffers());
}

test "received frames reach the queue as copies, in order; a full queue counts drops" {
    var arena: std.heap.FixedBufferAllocator = .init(&test_memory);
    var device = try startTest(&arena, 256);
    var queue: FrameQueue(4) = .{};
    for (0..6) |i| {
        const bytes = testFrame(@intCast(i), 60 + i);
        try std.testing.expect(fake.inject(bytes[0 .. 60 + i]));
    }
    try std.testing.expectEqual(@as(usize, 6), device.receiveInto(&queue));
    try std.testing.expectEqual(@as(u64, 2), queue.rx_dropped);
    for (0..4) |i| {
        const got = queue.front().?;
        try std.testing.expectEqual(60 + i, got.len);
        try std.testing.expectEqual(@as(u8, @intCast(i)), got[1]);
        queue.discard();
    }
    // The buffers went back: the card can fill all of them again.
    try std.testing.expectEqual(@as(usize, 128), fake.receiveBuffers());
    try std.testing.expectEqual(@as(usize, 0), device.receiveInto(&queue));
}

test "sending copies the frame; a busy card makes send() return false, not wait" {
    var arena: std.heap.FixedBufferAllocator = .init(&test_memory);
    var device = try startTest(&arena, 8); // 4 transmit slots
    const bytes = testFrame(0xab, 100);
    try std.testing.expect(try device.send(bytes[0..100]));
    try std.testing.expectEqual(@as(usize, 1), fake.state.sent_count);
    try std.testing.expectEqualSlices(u8, bytes[0..100], fake.lastSent());

    fake.state.hold_transmit = true;
    for (0..4) |_| try std.testing.expect(try device.send(bytes[0..60]));
    try std.testing.expect(!try device.send(bytes[0..60]));
    try std.testing.expectEqual(@as(u64, 1), device.tx_full);

    fake.completeTransmit();
    try std.testing.expect(try device.send(bytes[0..60]));
    try std.testing.expectError(error.InvalidFrame, device.send(bytes[0..10]));
}

test "a missing card is NoNetworkDevice" {
    var arena: std.heap.FixedBufferAllocator = .init(&test_memory);
    fake.reset(256);
    fake.state.present = false;
    try std.testing.expectError(error.NoNetworkDevice, TestDevice.start(arena.allocator()));
}
