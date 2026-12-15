//! The only native networking: a polled legacy virtio-net driver that moves
//! raw Ethernet frames. Everything above the wire (ARP, IP, TCP, DHCP, HTTP)
//! is JavaScript in metal/net/.
const std = @import("std");
const io = @import("io.zig");
const memory = @import("memory.zig");
const virtio = @import("virtio.zig");

const mac_feature = 1 << 5;
const receive_queue = 0;
const transmit_queue = 1;
const header_size = 10; // virtio_net_hdr without mergeable buffers
const slot_size = 2048;
const data_offset = 16;
pub const max_frame = 1514; // Ethernet without the FCS, which the device adds
const max_slots = 128;

const Slots = struct {
    queue: virtio.Queue,
    buffers: []align(virtio.page_size) u8,
    count: u16,

    fn start(frames: *memory.Frames, port: u16, index: u16) !Slots {
        const queue = try virtio.Queue.start(frames, port, index);
        // Each frame takes two descriptors: the header and the frame. That is
        // the layout a legacy device without VIRTIO_F_ANY_LAYOUT requires.
        const count: u16 = @min(queue.count / 2, max_slots);
        const buffers = try frames.allocator().alignedAlloc(u8, .fromByteUnits(virtio.page_size), @as(usize, count) * slot_size);
        @memset(buffers, 0);
        return .{ .queue = queue, .buffers = buffers, .count = count };
    }

    fn slot(self: Slots, index: usize) []u8 {
        return self.buffers[index * slot_size ..][0..slot_size];
    }

    /// Point descriptors 2i and 2i+1 at slot i: header, then up to `length` bytes.
    fn describe(self: Slots, index: u16, length: u32, flags: u16) void {
        const descriptors = self.queue.descriptors();
        const base = @intFromPtr(self.slot(index).ptr);
        descriptors[2 * index] = .{ .address = base, .length = header_size, .flags = virtio.next | flags, .next_index = 2 * index + 1 };
        descriptors[2 * index + 1] = .{ .address = base + data_offset, .length = length, .flags = flags, .next_index = 0 };
    }
};

pub const Device = struct {
    port: u16,
    mac: [6]u8,
    receive: Slots,
    transmit: Slots,
    transmit_free: [max_slots]bool = @splat(true),
    received: u64 = 0,
    sent: u64 = 0,

    pub fn start(frames: *memory.Frames) !Device {
        const port = virtio.findDevice(0x1000) catch |err| return switch (err) {
            error.NoVirtioDevice => error.NoNetworkDevice,
            else => error.InvalidNetworkPort,
        };
        virtio.reset(port) catch return error.NetworkResetFailed;
        io.writePort(port + virtio.device_status, 1); // Acknowledge.
        io.writePort(port + virtio.device_status, 3); // Driver present.
        const features = io.read32(port + virtio.host_features);
        if (features & mac_feature == 0) return error.NetworkWithoutMac;
        io.write32(port + virtio.guest_features, mac_feature);

        var device: Device = .{
            .port = port,
            .mac = undefined,
            .receive = Slots.start(frames, port, receive_queue) catch return error.InvalidNetworkQueue,
            .transmit = Slots.start(frames, port, transmit_queue) catch return error.InvalidNetworkQueue,
        };
        for (&device.mac, 0..) |*byte, i| byte.* = io.readPort(port + virtio.device_config + @as(u16, @intCast(i)));

        for (0..device.receive.count) |i| {
            const index: u16 = @intCast(i);
            device.receive.describe(index, max_frame, virtio.device_writes);
            device.receive.queue.offer(2 * index);
        }
        io.writePort(port + virtio.device_status, 7); // Driver OK.
        device.receive.queue.notify();
        return device;
    }

    /// Copy the next received frame into `out`. Returns its length, or 0 when
    /// nothing has arrived. A frame longer than `out` is cut short.
    pub fn poll(self: *Device, out: []u8) usize {
        const done = self.receive.queue.take() orelse return 0;
        const index: u16 = @intCast(done.id / 2);
        const length = @min(done.length -| header_size, max_frame, out.len);
        @memcpy(out[0..length], self.receive.slot(index)[data_offset..][0..length]);
        self.receive.queue.offer(2 * index); // The same buffer goes back to the device.
        self.receive.queue.notify();
        self.received += 1;
        return length;
    }

    /// True when a frame is waiting, without taking it.
    pub fn pending(self: *Device) bool {
        return self.receive.queue.hasUsed();
    }

    fn reclaim(self: *Device) void {
        while (self.transmit.queue.take()) |done| self.transmit_free[done.id / 2] = true;
    }

    /// Queue one frame for sending. Waits briefly if every slot is in flight.
    pub fn send(self: *Device, frame: []const u8) !void {
        if (frame.len < 14 or frame.len > max_frame) return error.InvalidFrame;
        // JavaScript calls this with interrupts masked, so the wait for a
        // free slot counts spins rather than timer ticks.
        var spins: usize = 0;
        const index: u16 = find: while (true) : (spins += 1) {
            self.reclaim();
            for (self.transmit_free[0..self.transmit.count], 0..) |free, i| {
                if (free) break :find @intCast(i);
            }
            if (spins >= 50_000_000) return error.NetworkSendTimeout;
            std.atomic.spinLoopHint();
        };
        self.transmit_free[index] = false;
        const slot = self.transmit.slot(index);
        @memset(slot[0..header_size], 0);
        @memcpy(slot[data_offset..][0..frame.len], frame);
        self.transmit.describe(index, @intCast(frame.len), 0);
        self.transmit.queue.offer(2 * index);
        self.transmit.queue.notify();
        self.sent += 1;
    }
};
